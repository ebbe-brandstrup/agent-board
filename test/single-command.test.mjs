import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { Answer, runSingleCommand } from '../src/command.mjs';
import { subcommand } from '../src/subcommands.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const echo = subcommand('--as <id> [--timeout <ms>]', 'Answers with what it was given.', async ({ as, timeout }) => ({ as: as.toString(), timeout }));

test('a command of one form answers with its value and exits 0', async () => {
  assert.deepEqual(await runSingleCommand('echo', echo, ['--as', 'run/critic', '--timeout', '5'], {}), { exitCode: 0, value: { as: 'run/critic', timeout: 5 } });
});

test('a command of one form prints its form and what it does for --help', async () => {
  assert.deepEqual(await runSingleCommand('echo', echo, ['--help'], {}), { exitCode: 0, value: { usage: 'echo --as <id> [--timeout <ms>]', does: 'Answers with what it was given.' } });
});

test('a bad invocation exits 2 and a refusal exits 1, each as one JSON value', async () => {
  const badInvocation = await runSingleCommand('echo', echo, ['--to', 'x'], {});
  assert.deepEqual([badInvocation.exitCode, badInvocation.value.refused], [2, 'bad-invocation']);
  assert.match(badInvocation.value.why, /^echo: /);
  const refusing = subcommand('', 'Refuses.', async () => { throw new BoardRefusal('not-granted', 'no'); });
  assert.deepEqual(await runSingleCommand('refuse', refusing, [], {}), { exitCode: 1, value: { refused: 'not-granted', why: 'no' } });
});

test('a run may answer with an exit status and standard error of its own, beside its one JSON value', async () => {
  const handing = subcommand('', 'Hands over.', async () => new Answer({ handedOver: ['m1'] }, { exitCode: 2, stderr: 'the text' }));
  assert.deepEqual(await runSingleCommand('hand', handing, [], {}), { exitCode: 2, value: { handedOver: ['m1'] }, stderr: 'the text' });
});

test('a door a harness runs answers a refusal and a bad invocation alike with exit 1, its reason on standard error as well', async () => {
  const refusing = subcommand('--as <id>', 'Refuses.', async () => { throw new BoardRefusal('not-granted', 'no'); });
  assert.deepEqual(await runSingleCommand('door', refusing, ['--as', 'run/critic'], {}, { forHarness: true }), { exitCode: 1, value: { refused: 'not-granted', why: 'no' }, stderr: 'door: no\n' });
  const bad = await runSingleCommand('door', refusing, ['--to', 'x'], {}, { forHarness: true });
  assert.deepEqual([bad.exitCode, bad.value.refused], [1, 'bad-invocation']);
  assert.equal(bad.stderr, `${bad.value.why}\n`);
});
