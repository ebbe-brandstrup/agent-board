import { eventually, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { isRunning, killIfStill, processStateOf, runProcess, startWatched } from './support/places/run-board.mjs';
import { processIdentity } from '../src/harness-process.mjs';

/** Far more than a pipe holds, so writing it to a command that has ended fails rather than waiting in the pipe. */
const MORE_THAN_A_PIPE_HOLDS = 'x'.repeat(4 * 1024 * 1024);

test('a command that ends without reading its standard input is run to its end, its status answered, whether it is given no input or more than a pipe holds', async () => {
  for (const [name, stdin] of [['no input', ''], ['more than a pipe holds', MORE_THAN_A_PIPE_HOLDS]]) {
    const ran = await runProcess('/bin/sh', ['-c', 'echo done; exit 3'], { env: process.env, stdin });
    assert.deepEqual([ran.status, ran.stdout], [3, 'done\n'], name);
  }
});

test('a process recorded with its start is killed while its id is still that process', async () => {
  const { pid, exited } = await startWatched('/bin/sh', ['-c', 'read line'], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
  const { startedAt } = await processIdentity(pid);
  assert.equal(await killIfStill({ pid, startedAt }), true);
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
});

test('a process id now held by another process than the one recorded, or recorded without its start, is not killed', async () => {
  const { pid, stop } = await startWatched('/bin/sh', ['-c', 'read line'], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
  try {
    assert.equal(await killIfStill({ pid, startedAt: 'the start of the process the id was recorded for' }), false);
    assert.equal(await killIfStill({ pid }), false, 'a record without its start');
    assert.equal(await isRunning(pid), true);
  } finally {
    await stop();
  }
});

test('a process that has ended, its parent not having collected it, is not running', async (t) => {
  const parent = await startWatched('/bin/sh', ['-c', 'true & echo $!; exec sleep 600'], { env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => parent.stop());
  const [said] = await once(parent.child.stdout, 'data');
  const ended = Number(String(said));
  await eventually(t.signal, () => processStateOf(ended), (state) => state.startsWith('Z'), `process ${ended} has ended, and its parent has not collected it`);
  assert.equal(await isRunning(ended), false);
});
