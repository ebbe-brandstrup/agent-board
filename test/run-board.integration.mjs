import { eventually, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { endWithItsDescendants, isRunning, killIfStill, processStateOf, runProcess, startWatched, textOf } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { processIdentity } from '../src/harness-process.mjs';

const scratch = scratchFolders('board-run-board-');

/** Far more than a pipe holds, so writing it to a command that has ended fails rather than waiting in the pipe. */
const MORE_THAN_A_PIPE_HOLDS = 'x'.repeat(4 * 1024 * 1024);

test('a command that ends without reading its standard input is run to its end, its status answered, whether it is given no input or more than a pipe holds', async () => {
  for (const [name, stdin] of [['no input', ''], ['more than a pipe holds', MORE_THAN_A_PIPE_HOLDS]]) {
    const ran = await runProcess('/bin/sh', ['-c', 'echo done; exit 3'], { env: process.env, stdin });
    assert.deepEqual([ran.status, ran.stdout], [3, 'done\n'], name);
  }
});

test('what a started command printed is there to read once it has ended, though nobody read it before', async ({ signal }) => {
  const { child } = await startWatched('/bin/sh', ['-c', 'echo said; echo complained >&2'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  await eventually(signal, () => [child.stdio[1], child.stdio[2]].every(({ closed }) => closed), Boolean, 'the command has ended and its outputs are closed');
  assert.deepEqual([await textOf(child.stdout), await textOf(child.stderr)], ['said\n', 'complained\n']);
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

test("a command ended with its descendants has ended, and so has each process below it, its children's children too", async ({ signal }) => {
  const pids = path.join(await scratch(), 'pids');
  const started = await startWatched('/bin/sh', ['-c', `sh -c 'sleep 600 & echo $! >> "$1"; wait' sh "$1" & echo $! >> "$1"; wait`, 'sh', pids], { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] });
  const below = await eventually(signal, async () => (await readFile(pids, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number), (found) => found.length === 2, 'the child and its child say who they are');
  await endWithItsDescendants(started);
  assert.deepEqual(await Promise.all([started.pid, ...below].map(isRunning)), [false, false, false]);
});

test("a command that has ended is ended with its descendants at once, signalling nothing, as its id may since be another process's", async () => {
  const started = await startWatched('/bin/sh', ['-c', 'exit 0'], { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] });
  await started.exited;
  const stillRunning = await startWatched('/bin/sh', ['-c', 'read line'], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
  try {
    await endWithItsDescendants({ ...started, pid: stillRunning.pid });
    assert.equal(await isRunning(stillRunning.pid), true);
  } finally {
    await stillRunning.stop();
  }
});
