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

/**
 * A shell whose child ends only once the shell has become `sleep`, which never collects it: the child
 * waits for a byte on the shell's standard input, kept as descriptor 4 because an asynchronous
 * command's own standard input is `/dev/null`, and the case sends that byte only after `ps` names the
 * shell's command `sleep`. A child that ended before the exec could be collected by the shell itself.
 */
const ENDS_ONCE_ITS_PARENT_SLEEPS = 'exec 4<&0; head -c 1 <&4 >/dev/null & echo $!; exec sleep 600 4<&-';

/** The command a process runs, as `ps` names it. */
const commandOf = async (pid) => (await runProcess('ps', ['-o', 'comm=', '-p', String(pid)], { env: process.env })).stdout.trim();

test('a process that has ended, its parent not having collected it, is not running', async (t) => {
  const parent = await startWatched('/bin/sh', ['-c', ENDS_ONCE_ITS_PARENT_SLEEPS], { env: process.env, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => parent.stop());
  const [said] = await once(parent.child.stdout, 'data');
  const ended = Number(String(said));
  await eventually(t.signal, () => commandOf(parent.pid), (command) => command.endsWith('sleep'), 'the parent has become sleep, which collects no child');
  parent.child.stdin.end('x');
  await eventually(t.signal, () => processStateOf(ended), (state) => state.startsWith('Z'), `process ${ended} has ended, and its parent has not collected it`);
  assert.equal(await isRunning(ended), false);
});
