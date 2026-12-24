import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { Answer, runSingleCommand } from '../src/command.mjs';
import { Command } from '../src/contract.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

/** A command of `form` that runs `run`; what it says of itself is `self-explaining.test.mjs`'s to hold. */
const commandOf = (form, run) => new Command({ form, does: 'Stands in.', prints: 'Something.', refuses: { 'not-granted': 'it may not' }, run });
const echo = commandOf('--as <id> [--timeout <ms>]', async ({ as, timeout }) => ({ as: as.toString(), timeout }));

test('a command of one form answers with its value and exits 0', async () => {
  assert.deepEqual(await runSingleCommand('echo', echo, ['--as', 'run/critic', '--timeout', '5'], {}), { exitCode: 0, value: { as: 'run/critic', timeout: 5 } });
});

test('a bad invocation exits 2 and a refusal exits 1, each as one JSON value', async () => {
  const badInvocation = await runSingleCommand('echo', echo, ['--to', 'x'], {});
  assert.deepEqual([badInvocation.exitCode, badInvocation.value.refused], [2, 'bad-invocation']);
  assert.match(badInvocation.value.why, /^echo: /);
  const refusing = commandOf('', async () => { throw new BoardRefusal('not-granted', 'no'); });
  assert.deepEqual(await runSingleCommand('refuse', refusing, [], {}), { exitCode: 1, value: { refused: 'not-granted', why: 'no' } });
});

test('a run may answer with an exit status and standard error of its own, beside its one JSON value', async () => {
  const handing = commandOf('', async () => new Answer({ handedOver: ['m1'] }, { exitCode: 2, stderr: 'the text' }));
  assert.deepEqual(await runSingleCommand('hand', handing, [], {}), { exitCode: 2, value: { handedOver: ['m1'] }, stderr: 'the text' });
});
