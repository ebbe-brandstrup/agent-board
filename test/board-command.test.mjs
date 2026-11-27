import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const board = fileURLToPath(new URL('../bin/board.mjs', import.meta.url));

function runBoard(...args) {
  const { status, stdout } = spawnSync(process.execPath, [board, ...args], { encoding: 'utf8' });
  return { status, value: JSON.parse(stdout) };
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
    forward: '[--watch <ms>]',
  });
  assert.deepEqual(Object.keys(forms), ['post', 'listen', 'read', 'heartbeat', 'facts', 'present', 'forward']);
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

for (const name of ['post', 'listen', 'read', 'heartbeat', 'facts', 'present', 'forward']) {
  test(`the listed subcommand ${name} is a bad invocation saying it is not available`, () => {
    const { status, value } = runBoard(name, 'run/critic');
    assert.equal(status, 2);
    assert.equal(value.refused, 'bad-invocation');
    assert.equal(value.why, `board ${name} is not available in this build`);
  });
}
