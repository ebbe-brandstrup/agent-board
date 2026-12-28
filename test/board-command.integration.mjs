import { after, afterEach, beforeEach, describe, eventually, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { openBoard } from '../src/open-board.mjs';
import { endBoardProcesses } from './support/places/local/started-forwarders.mjs';
import { FORWARDER_LOG } from '../src/local/forwarder-starter.mjs';
import { linesSaid } from './support/places/local/forwarder-output.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { MEANING_OF_ABSENCE, meaningOfState } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCommand } from '../src/command.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BEYOND_THE_WATCHDOG_MS } from './support/places/case-boards.mjs';
import { commandPath } from './support/places/commands.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const board = commandPath('board');
const scratch = mkdtempSync(path.join(tmpdir(), 'board-command-'));
after(async () => {
  await endBoardProcesses(path.join(scratch, 'board'));
  await endBoardProcesses(path.join(scratch, 'started-on'));
  rmSync(scratch, { recursive: true, force: true });
});
/** The state folder every command here keeps what it keeps on this machine in, as BOARD_STATE. */
const STATE = path.join(scratch, 'state');
const localConfig = path.join(scratch, 'local.json');
writeFileSync(localConfig, JSON.stringify({ folder: path.join(scratch, 'board') }));

function runBoard(...args) {
  return runBoardWith({ BOARD_CONFIG: localConfig }, ...args);
}

function runBoardWith(env, ...args) {
  const { status, stdout } = spawnSync(process.execPath, [board, ...args], { encoding: 'utf8', env: { ...process.env, BOARD_STATE: STATE, ...env } });
  return { status, value: stdout === '' ? undefined : JSON.parse(stdout) };
}

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test('a command whose standard output cannot be written ends with its own exit status, 0 for board --help', () => {
  const readOnly = openSync(localConfig, 'r');
  try {
    const { status } = spawnSync(process.execPath, [board, '--help'], { stdio: ['ignore', readOnly, 'ignore'], env: { ...process.env, BOARD_CONFIG: localConfig, BOARD_STATE: STATE } });
    assert.equal(status, 0);
  } finally {
    closeSync(readOnly);
  }
});

test("a local board's command starts a forwarder from the board entry beside the running command", async ({ signal }) => {
  const folder = path.join(scratch, 'started-on');
  const config = path.join(scratch, 'started-on.json');
  const settings = { folder, leases: { forwarder: BEYOND_THE_WATCHDOG_MS } };
  writeFileSync(config, JSON.stringify(settings));
  const critic = MemberId.parse('run/critic');
  const local = openBoard({ adapter: 'local', ...settings }, { env: { ...process.env, BOARD_CONFIG: config, BOARD_STATE: STATE }, clock: systemClock, running: board });
  assert.deepEqual(await local.port.present(critic), { present: false });
  assert.equal((await liveForwarderRecords(path.join(folder, 'forwarders'))).length, 1, 'the forwarder the command started holds the lease');
  await eventually(signal, () => linesSaid(path.join(folder, FORWARDER_LOG)), (said) => said.some(({ forwarding }) => forwarding !== undefined), 'the started forwarder says what it forwards');
});

test('--idle is for a forwarder that watches: without --watch it is refused as bad-invocation, making nothing, and so on a NATS board', async () => {
  const folder = path.join(scratch, 'idle-without-watch');
  const local = openBoard({ adapter: 'local', folder }, { env: {}, clock: virtualClock() });
  const withoutWatch = await runCommand(['forward', '--idle', '1000'], { board: async () => local, readStdin: async () => '' });
  assert.deepEqual([withoutWatch.exitCode, withoutWatch.value.refused, existsSync(folder)], [2, 'bad-invocation', false]);
  const nats = openBoard({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }, { env: {}, clock: virtualClock() });
  await assert.rejects(nats.forward({ grants: scratch, idle: 1000, watch: 200, readInput: async () => '', emit: () => {} }), (error) => refusedAs('bad-invocation')(error) && /--idle/.test(error.message));
});

test('a NATS board reached with no keeper is refused as no-credential, exit 1, without reaching for its server', () => {
  const config = path.join(scratch, 'nats.json');
  writeFileSync(config, JSON.stringify({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }));
  const { status, value } = runBoardWith({ BOARD_CONFIG: config, BOARD_KEEPER: '' }, 'present', 'run/critic');
  assert.deepEqual([status, value.refused], [1, 'no-credential']);
  assert.match(value.why, /board keep/);
});

test('a member with no record is not present, and is deaf with no since, said with what that means', () => {
  assert.deepEqual(runBoard('present', 'run/critic'), { status: 0, value: { present: false, means: MEANING_OF_ABSENCE } });
  assert.deepEqual(runBoard('state', 'run/critic'), { status: 0, value: { state: 'deaf', means: meaningOfState('deaf') } });
});

test('an error that is not a refusal is printed as one board-failed value with exit 1: a board folder that cannot be made', () => {
  const blocker = path.join(scratch, 'a-file');
  writeFileSync(blocker, '');
  const config = path.join(scratch, 'under-a-file.json');
  writeFileSync(config, JSON.stringify({ folder: path.join(blocker, 'board') }));
  const { status, value } = runBoardWith({ BOARD_CONFIG: config }, 'heartbeat', '--as', 'run/critic');
  assert.deepEqual([status, value?.refused], [1, 'board-failed']);
  assert.match(value.why, /a-file/);
});

describe('the board command on a board with members', () => {
  let onBoard;
  beforeEach(async () => {
    onBoard = await newLocalBoard();
    await onBoard.grant(GRANTS);
  });
  afterEach(() => onBoard.close());

  test('the forwarder prints the board folder it forwards for first, then one line per pass', async () => {
    await onBoard.allowForwarders();
    const { status, stdout } = await onBoard.runText(['forward']);
    assert.equal(status, 0);
    const lines = stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(lines[0], { forwarding: onBoard.folder });
    assert.equal(lines.length, 2);
  });

  test('each command reading or writing the record prints one JSON value, its answer, and nothing on standard error', async () => {
    await onBoard.start();
    const posted = await onBoard.runText(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'quiet']);
    const { id } = JSON.parse(posted.stdout);
    const answers = [
      [['facts', id, '--as', MEMBERS.critic], (value) => typeof value.delivered === 'string'],
      [['listen', '--as', MEMBERS.critic], (value) => value.id === id],
      [['read', id, '--as', MEMBERS.critic], (value) => value.read === id],
      [['thread', id, '--as', MEMBERS.critic], (value) => value.posts.some((one) => one.id === id && typeof one.facts.read === 'string')],
      [['threads', '--as', MEMBERS.critic, '--open'], (value) => value.threads[0].id === id && value.total.threads === 1 && typeof value.means[value.threads[0].participants[0].state] === 'string'],
      [['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder], (value) => value.posts.some((one) => one.id === id)],
    ];
    for (const [args, answered] of answers) {
      const { status, stdout, stderr } = await onBoard.runText(args);
      const lines = stdout.trimEnd().split('\n');
      assert.deepEqual([status, lines.length, stderr, answered(JSON.parse(lines[0]))], [0, 1, '', true], `${args.join(' ')}: ${stdout}`);
    }
    assert.deepEqual([posted.status, posted.stderr], [0, '']);
  });

  test('inbox prints the messages to its member, and --of and --unread are taken', async () => {
    await onBoard.start();
    const lead = { ...GRANTS.members[MEMBERS.orchestrator], inbox: [MEMBERS.critic] };
    await onBoard.grant({ members: { ...GRANTS.members, [MEMBERS.orchestrator]: lead } });
    const post = async (text) => (await onBoard.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value.id;
    const [wasRead, unread] = [await post('read'), await post('unread')];
    await onBoard.run(['read', wasRead, '--as', MEMBERS.critic]);
    const listed = async (...args) => {
      const { status, value } = await onBoard.run(['inbox', ...args]);
      return [status, value.inbox.map(({ id, text, facts }) => [id, text, Object.keys(facts).sort()])];
    };
    const [first, second] = [[wasRead, 'read', ['delivered', 'read']], [unread, 'unread', ['delivered']]];
    assert.deepEqual(await listed('--as', MEMBERS.critic), [0, [first, second]]);
    assert.deepEqual(await listed('--as', MEMBERS.orchestrator, '--of', MEMBERS.critic, '--unread'), [0, [second]]);
  });

  test('A7 a heartbeat answers its member present until a time, and the board then shows the member present', async () => {
    const beat = await onBoard.run(['heartbeat', '--as', MEMBERS.critic, '--ttl', '3600000']);
    assert.deepEqual([beat.status, beat.value.present, Number.isNaN(msOfTime(beat.value.until))], [0, true, false], JSON.stringify(beat.value));
    assert.deepEqual(await onBoard.run(['present', MEMBERS.critic]), { status: 0, value: { present: true } });
  });
});
