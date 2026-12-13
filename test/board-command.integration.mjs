import { after, afterEach, beforeEach, describe, eventually, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { openBoard } from '../src/open-board.mjs';
import { endBoardProcesses } from './support/places/local/started-forwarders.mjs';
import { FORWARDER_LOG } from '../src/local/forwarder-starter.mjs';
import { readForwarderRecords } from '../src/local/forwarder-record.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCommand } from '../src/command.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { framed } from '../src/receiver/frame.mjs';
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
const localConfig = path.join(scratch, 'local.json');
writeFileSync(localConfig, JSON.stringify({ folder: path.join(scratch, 'board') }));

function runBoard(...args) {
  return runBoardWith({ BOARD_CONFIG: localConfig }, ...args);
}

function runBoardWith(env, ...args) {
  const { status, stdout } = spawnSync(process.execPath, [board, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { status, value: stdout === '' ? undefined : JSON.parse(stdout) };
}

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test('board --help prints one JSON value listing every subcommand with its arguments, and exits 0', () => {
  const { status, value } = runBoard('--help');
  assert.equal(status, 0);
  const forms = Object.fromEntries(Object.entries(value.subcommands).map(([name, { arguments: args }]) => [name, args]));
  assert.deepEqual(forms, {
    post: '--from <id> --to <id> [--id <msg>] [--reply-to <msg>] <text>',
    listen: '--as <id> [--timeout <ms>]',
    read: '<msg> --as <id>',
    heartbeat: '--as <id> [--ttl <ms>]',
    facts: '<msg> --as <id>',
    present: '<id>',
    posts: '--as <id> --from <id>',
    show: '<msg> --as <id>',
    forward: '[--watch <ms>] [--idle <ms>] [--grants <name>]',
    keep: '',
    issue: '--as <id> --grants <name>',
    revoke: '--as <id>',
    provision: '',
  });
  assert.deepEqual(Object.keys(forms), ['post', 'listen', 'read', 'heartbeat', 'facts', 'present', 'posts', 'show', 'forward', 'keep', 'issue', 'revoke', 'provision']);
  for (const [name, { does }] of Object.entries(value.subcommands)) assert.ok(does.length > 0, name);
  assert.match(value.subcommands.post.does, /`-`.*standard input/);
});

test('a post requiring a listener is a bad invocation: exit 2, the flag is no longer one the command takes', () => {
  const { status, value } = runBoard('post', '--from', 'run/builder', '--to', 'run/critic', '--require-listener', 'hello');
  assert.equal(status, 2);
  assert.equal(value.refused, 'bad-invocation');
  assert.match(value.why, /require-listener/);
});

for (const name of ['shout', 'constructor']) {
  test(`an unknown subcommand is a bad invocation: exit 2 with the reason as one JSON value: ${name}`, () => {
    const { status, value } = runBoard(name, 'run/critic');
    assert.equal(status, 2);
    assert.equal(value.refused, 'bad-invocation');
    assert.equal(value.why, `board has no subcommand "${name}"; see board --help`);
  });
}

test('no subcommand at all is a bad invocation', () => {
  const { status, value } = runBoard();
  assert.equal(status, 2);
  assert.equal(value.refused, 'bad-invocation');
  assert.match(value.why, /needs a subcommand/);
});

for (const [args, missing] of [
  [['post', '--to', 'run/critic', 'hello'], '--from'],
  [['listen'], '--as'],
  [['read', '--as', 'run/critic'], '<msg>'],
  [['present'], '<id>'],
  [['posts', '--as', 'run/critic'], '--from'],
]) {
  test(`a subcommand missing an argument is a bad invocation naming it: ${args.join(' ')}`, () => {
    const { status, value } = runBoard(...args);
    assert.equal(status, 2);
    assert.equal(value.refused, 'bad-invocation');
    assert.ok(value.why.startsWith(`board ${args[0]}: `), value.why);
    assert.ok(value.why.includes(missing), value.why);
  });
}

test('a malformed member id is a refusal, exit 1, not a bad invocation', () => {
  const { status, value } = runBoard('present', 'run.critic');
  assert.equal(status, 1);
  assert.equal(value.refused, 'bad-member');
});

test('a board configuration naming no file is refused as bad-config, exit 1', () => {
  const { status, value } = runBoardWith({ BOARD_CONFIG: path.join(scratch, 'missing.json') }, 'present', 'run/critic');
  assert.equal(status, 1);
  assert.equal(value.refused, 'bad-config');
});

test("a local board's command starts a forwarder from the board entry beside the running command", async ({ signal }) => {
  const folder = path.join(scratch, 'started-on');
  const config = path.join(scratch, 'started-on.json');
  writeFileSync(config, JSON.stringify({ folder }));
  const critic = MemberId.parse('run/critic');
  const local = openBoard({ adapter: 'local', folder }, { env: { ...process.env, BOARD_CONFIG: config }, clock: systemClock, running: board });
  assert.equal(await local.port.present(critic), false);
  assert.equal((await readForwarderRecords(path.join(folder, 'forwarders'))).length, 1, 'the forwarder the command started holds the lease');
  await eventually(signal, () => readFileSync(path.join(folder, FORWARDER_LOG), 'utf8'), (said) => /"forwarding"/.test(said), 'the started forwarder says what it forwards');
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

test('board-read on a NATS board with no keeper refuses, exit 1, with the reason on standard error', () => {
  const config = path.join(scratch, 'nats-read.json');
  writeFileSync(config, JSON.stringify({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }));
  const id = BoardId.fresh(systemClock);
  const frame = framed({ id, from: MemberId.parse('run/builder'), thread: id, text: 'handed over', verifiedBy: 'credential' }, { reader: MemberId.parse('run/critic') });
  const { status, stderr } = spawnSync(process.execPath, [commandPath('board-read'), '--as', 'run/critic', '--harness', 'pi'], { input: frame, encoding: 'utf8', env: { ...process.env, BOARD_CONFIG: config, BOARD_KEEPER: '' } });
  assert.equal(status, 1);
  assert.match(stderr, /^board-read: the NATS board takes a member's credential from its keeper; start one with `board keep`/);
});

test('a message id that is not a board id is a bad invocation, exit 2', () => {
  const { status, value } = runBoard('facts', 'm1', '--as', 'run/critic');
  assert.deepEqual([status, value.refused], [2, 'bad-invocation']);
});

test('a member with no heartbeat is not present', () => {
  assert.deepEqual(runBoard('present', 'run/critic'), { status: 0, value: { present: false } });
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
      [['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder], (value) => value.posts.some((one) => one.id === id)],
    ];
    for (const [args, answered] of answers) {
      const { status, stdout, stderr } = await onBoard.runText(args);
      const lines = stdout.trimEnd().split('\n');
      assert.deepEqual([status, lines.length, stderr, answered(JSON.parse(lines[0]))], [0, 1, '', true], `${args.join(' ')}: ${stdout}`);
    }
    assert.deepEqual([posted.status, posted.stderr], [0, '']);
  });

  test('A7 a heartbeat answers its member present until a time, and the board then shows the member present', async () => {
    const beat = await onBoard.run(['heartbeat', '--as', MEMBERS.critic, '--ttl', '3600000']);
    assert.deepEqual([beat.status, beat.value.present, Number.isNaN(msOfTime(beat.value.until))], [0, true, false], JSON.stringify(beat.value));
    assert.deepEqual(await onBoard.run(['present', MEMBERS.critic]), { status: 0, value: { present: true } });
  });
});
