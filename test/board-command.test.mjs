import { after, test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { openBoard } from '../src/open-board.mjs';
import { endBoardProcesses } from './local/started-forwarders.mjs';
import { fakeBoardEntryIn } from './local/fake-board-entry.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCommand } from '../src/command.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { commandPath } from './commands.mjs';
import { steppedClock, virtualClock } from './clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';

const board = commandPath('board');
const scratch = mkdtempSync(path.join(tmpdir(), 'board-command-'));
after(async () => {
  await endBoardProcesses(path.join(scratch, 'board'));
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
    state: '<id>',
    posts: '--as <id> --from <id>',
    show: '<msg> --as <id>',
    forward: '[--watch <ms>] [--idle <ms>] [--grants <name>]',
    keep: '',
    issue: '--as <id> --grants <name>',
    revoke: '--as <id>',
    provision: '',
  });
  assert.deepEqual(Object.keys(forms), ['post', 'listen', 'read', 'heartbeat', 'facts', 'present', 'state', 'posts', 'show', 'forward', 'keep', 'issue', 'revoke', 'provision']);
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
  [['state'], '<id>'],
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

test("every board's forwarder takes its grants where its adapter keeps them: a local one refuses --grants, a NATS one needs it", async () => {
  const local = openBoard({ adapter: 'local', folder: path.join(scratch, 'unused') }, { env: {}, clock: virtualClock() });
  await assert.rejects(local.forward({ grants: scratch, emit: () => {} }), refusedAs('bad-invocation'));
  const nats = openBoard({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }, { env: {}, clock: virtualClock() });
  await assert.rejects(nats.forward({ readInput: async () => '', emit: () => {} }), refusedAs('bad-invocation'));
});

test("a local board's command starts a forwarder from the board entry beside the running command, and a NATS board's command starts none", async () => {
  const fake = await fakeBoardEntryIn(mkdtempSync(path.join(scratch, 'entry-')));
  const critic = MemberId.parse('run/critic');
  const local = openBoard({ adapter: 'local', folder: path.join(scratch, 'started-on') }, { env: {}, clock: steppedClock(), running: fake.running });
  assert.deepEqual(await local.port.present(critic), { present: false });
  assert.equal((await fake.runs()).length, 1, 'the local board started one');
  const nats = openBoard({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }, { env: {}, clock: steppedClock(), running: fake.running });
  await assert.rejects(nats.port.present(critic), refusedAs('no-credential'));
  assert.equal((await fake.runs()).length, 1, 'the NATS board started none');
});

test('--idle is for a forwarder that watches: without --watch it is refused as bad-invocation, making nothing, and so on a NATS board', async () => {
  const folder = path.join(scratch, 'idle-without-watch');
  const local = openBoard({ adapter: 'local', folder }, { env: {}, clock: virtualClock() });
  const withoutWatch = await runCommand(['forward', '--idle', '1000'], { board: async () => local, readStdin: async () => '' });
  assert.deepEqual([withoutWatch.exitCode, withoutWatch.value.refused, existsSync(folder)], [2, 'bad-invocation', false]);
  const nats = openBoard({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }, { env: {}, clock: virtualClock() });
  await assert.rejects(nats.forward({ grants: scratch, idle: 1000, watch: 200, readInput: async () => '', emit: () => {} }), (error) => refusedAs('bad-invocation')(error) && /--idle/.test(error.message));
});

test('a forwarder given --watch and --idle is run with both', async () => {
  const asked = [];
  const board = async () => ({ forward: async (options) => { asked.push(options); return { stopped: 'x' }; } });
  const { exitCode } = await runCommand(['forward', '--watch', '200', '--idle', '1000'], { board, readStdin: async () => '' });
  assert.deepEqual([exitCode, asked.map(({ watch, idle }) => ({ watch, idle }))], [0, [{ watch: 200, idle: 1000 }]]);
});

test("a keeper and the installation's doors run only on a NATS board: elsewhere each is refused as not-supported, exit 1", async () => {
  for (const args of [['keep'], ['issue', '--as', 'run/critic', '--grants', 'grants'], ['revoke', '--as', 'run/critic'], ['provision']]) {
    const { exitCode, value } = await runCommand(args, { board: async () => ({ port: {} }), readStdin: async () => '' });
    assert.deepEqual([exitCode, value.refused], [1, 'not-supported'], args[0]);
    assert.match(value.why, /NATS board/, args[0]);
  }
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

test('a member with no record is not present, and is deaf with no since', () => {
  assert.deepEqual(runBoard('present', 'run/critic'), { status: 0, value: { present: false } });
  assert.deepEqual(runBoard('state', 'run/critic'), { status: 0, value: { state: 'deaf' } });
});

test("board state prints the member's state and since as the port gives them, for the member named", async () => {
  const asked = [];
  const port = { memberState: async (member) => { asked.push(String(member)); return { state: 'listening', since: '2026-12-01T10:00:00.000Z' }; } };
  const { exitCode, value } = await runCommand(['state', 'run/critic'], { port: async () => port });
  assert.deepEqual([exitCode, value, asked], [0, { state: 'listening', since: '2026-12-01T10:00:00.000Z' }, ['run/critic']]);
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

test("a heartbeat without --ttl keeps its member present for the board's presence lease, and with --ttl for that time", async () => {
  const asked = [];
  const io = { board: async () => ({ port: { heartbeat: async (as, ttl) => { asked.push([String(as), ttl]); return { until: 'later' }; } }, timing: timingOf({ presence: 4321 }, virtualClock()) }) };
  await runCommand(['heartbeat', '--as', 'run/critic'], io);
  await runCommand(['heartbeat', '--as', 'run/critic', '--ttl', '99'], io);
  assert.deepEqual(asked, [['run/critic', 4321], ['run/critic', 99]]);
});

test('board heartbeat prints the presence the port answers, whatever it is, and nothing it asked for', async () => {
  for (const answered of [{ present: true, until: '2026-12-01T10:00:00.000Z' }, { present: false }]) {
    const io = { board: async () => ({ port: { heartbeat: async () => answered }, timing: timingOf({}, virtualClock()) }) };
    assert.deepEqual(await runCommand(['heartbeat', '--as', 'run/critic'], io), { exitCode: 0, value: answered }, JSON.stringify(answered));
  }
});
