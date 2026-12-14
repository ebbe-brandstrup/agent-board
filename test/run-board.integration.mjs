import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isRunning, killIfStill, runProcess, startWatched } from './support/places/run-board.mjs';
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
    assert.equal(isRunning(pid), true);
  } finally {
    await stop();
  }
});
