import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCommand } from '../src/command.mjs';

const board = fileURLToPath(new URL('../bin/board.mjs', import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), 'board-command-'));
const localConfig = path.join(scratch, 'local.json');
writeFileSync(localConfig, JSON.stringify({ folder: path.join(scratch, 'board') }));

function runBoard(...args) {
  return runBoardWith({ BOARD_CONFIG: localConfig }, ...args);
}

function runBoardWith(env, ...args) {
  const { status, stdout } = spawnSync(process.execPath, [board, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { status, value: stdout === '' ? undefined : JSON.parse(stdout) };
}

test('board --help prints one JSON value listing every subcommand with its arguments, and exits 0', () => {
  const { status, value } = runBoard('--help');
  assert.equal(status, 0);
  const forms = Object.fromEntries(Object.entries(value.subcommands).map(([name, { arguments: args }]) => [name, args]));
  assert.deepEqual(forms, {
    post: '--from <id> --to <id> [--reply-to <msg>] [--require-listener] <text>',
    listen: '--as <id> [--timeout <ms>]',
    read: '<msg> --as <id>',
    heartbeat: '--as <id> [--ttl <ms>]',
    facts: '<msg>',
    present: '<id>',
    posts: '--as <id> --from <id>',
    show: '<msg> --as <id>',
    forward: '[--watch <ms>]',
  });
  assert.deepEqual(Object.keys(forms), ['post', 'listen', 'read', 'heartbeat', 'facts', 'present', 'posts', 'show', 'forward']);
  for (const [name, { does }] of Object.entries(value.subcommands)) assert.ok(does.length > 0, name);
  assert.match(value.subcommands.post.does, /`-`.*standard input/);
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

test('the forwarder runs only on a board that has one: elsewhere it is refused as not-supported, exit 1', async () => {
  const { exitCode, value } = await runCommand(['forward'], { board: async () => ({ port: {} }) });
  assert.equal(exitCode, 1);
  assert.equal(value.refused, 'not-supported');
  assert.match(value.why, /local board/);
});

test('a NATS board, which this build does not carry, is refused as not-supported, exit 1', () => {
  const config = path.join(scratch, 'nats.json');
  writeFileSync(config, JSON.stringify({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'https://issuer.example' }));
  const { status, value } = runBoardWith({ BOARD_CONFIG: config }, 'present', 'run/critic');
  assert.deepEqual([status, value.refused], [1, 'not-supported']);
  assert.match(value.why, /NATS/);
});

test('a message id that is not a board id is a bad invocation, exit 2', () => {
  const { status, value } = runBoard('facts', 'm1');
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
