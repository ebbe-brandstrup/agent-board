import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { commandPath } from './support/places/commands.mjs';

const hookCommand = commandPath('board-agy-hook');
const event = JSON.stringify({ conversationId: 'c', rootConversationId: 'c', transcriptPath: '/nowhere', hookEventName: 'x' });

function run(args, env = {}) {
  const { BOARD_MEMBER, BOARD_CONFIG, ...rest } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [hookCommand, ...args], { encoding: 'utf8', input: event, env: { ...rest, ...env } });
  return { status, stdout, stderr };
}

test('with no member named, each hook as a process answers its nothing, with no board opened', () => {
  assert.deepEqual(['post-invocation', 'stop', 'pre-tool-use'].map((name) => run([name]).stdout), ['{}', '{}', '']);
});

test('an unknown hook name exits 1 with the reason on standard error and nothing on standard output', () => {
  const { status, stdout, stderr } = run(['no-such-hook']);
  assert.deepEqual([status, stdout, stderr === ''], [1, '', false]);
});

test('a board that cannot be reached leaves a hook answering its nothing, with the reason on standard error', () => {
  const { stdout, stderr } = run(['stop'], { BOARD_MEMBER: 'run/critic', PLUGIN_ROOT: '/plugin', BOARD_CONFIG: '/nowhere/config.json' });
  assert.deepEqual([stdout, stderr.startsWith('board-agy-hook stop:')], ['{}', true]);
});
