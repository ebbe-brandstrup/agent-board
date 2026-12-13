import { eventually, test } from './watchdog.mjs';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { inputWritten, isRunning, runProcess, signalled, signalledIfStill, startSupervised } from './run-board.mjs';
import { EventEmitter } from 'node:events';
import { processIdentity } from '../src/harness-process.mjs';

/** Far more than a pipe holds, so writing it to a command that has ended fails rather than waiting in the pipe. */
const MORE_THAN_A_PIPE_HOLDS = 'x'.repeat(4 * 1024 * 1024);

test('a command that ends without reading its standard input is run to its end, its status answered, whether it is given no input or more than a pipe holds', async () => {
  for (const [name, stdin] of [['no input', ''], ['more than a pipe holds', MORE_THAN_A_PIPE_HOLDS]]) {
    const ran = await runProcess('/bin/sh', ['-c', 'echo done; exit 3'], { env: process.env, stdin });
    assert.deepEqual([ran.status, ran.stdout], [3, 'done\n'], name);
  }
});

/** A standard input whose writing fails with `code`, as the platform reports a failed write or end. */
const inputFailingWith = (code) => {
  const stdin = new EventEmitter();
  const writing = inputWritten(stdin);
  stdin.emit('error', Object.assign(new Error(`write ${code}`), { code }));
  return writing;
};

test("writing to a command's standard input is not failed by the command having closed its end first, whichever way the platform says so", () => {
  for (const code of ['EPIPE', 'ENOTCONN', 'ECONNRESET']) assert.doesNotThrow(() => inputFailingWith(code).check(), code);
});

test("writing to a command's standard input that fails while the command's end is open fails the run", () => {
  assert.throws(() => inputFailingWith('EIO').check(), /write EIO/);
});

test('signalling a process that has already exited answers that nothing was sent, rather than throwing, whatever the signal', async () => {
  const ran = await runProcess('/bin/sh', ['-c', 'echo $$'], { env: process.env });
  const pid = Number.parseInt(ran.stdout, 10);
  for (const signal of ['SIGKILL', 'SIGCONT', 0]) assert.equal(signalled(pid, signal), false, String(signal));
});

test('signalling a process that runs sends the signal, and signal 0 answers that it runs', async () => {
  const { pid, exited } = await startSupervised('/bin/sh', ['-c', 'read line'], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
  assert.equal(signalled(pid, 0), true);
  assert.equal(signalled(pid, 'SIGKILL'), true);
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
});

test('a process recorded with its start is signalled while the id is still that process', async () => {
  const { pid, exited } = await startSupervised('/bin/sh', ['-c', 'read line'], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
  const { startedAt } = await processIdentity(pid);
  assert.equal(await signalledIfStill({ pid, startedAt }, 'SIGKILL'), true);
  const [, signal] = await exited;
  assert.equal(signal, 'SIGKILL');
});

test('a process id now held by another process than the one recorded, or by none, is not signalled', async () => {
  const { pid, stop } = await startSupervised('/bin/sh', ['-c', 'read line'], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
  try {
    assert.equal(await signalledIfStill({ pid, startedAt: 'the start of the process the id was recorded for' }, 'SIGKILL'), false);
    assert.equal(await signalledIfStill({ pid }, 'SIGKILL'), false, 'a record without its start');
    assert.equal(signalled(pid, 0), true, 'the process the id is held by still runs');
  } finally {
    await stop();
  }
  const ran = await runProcess('/bin/sh', ['-c', 'echo $$'], { env: process.env });
  assert.equal(await signalledIfStill({ pid: Number.parseInt(ran.stdout, 10), startedAt: 'any' }, 'SIGKILL'), false, 'an id held by no process');
});

test('a process that has exited and is not yet reaped does not run, though signal 0 still reaches it', async ({ signal }) => {
  const keeper = await startSupervised('/bin/sh', ['-c', 'exec 3<&0; read line <&3 & echo $!; exec tail -f /dev/null 3<&-'], { env: process.env, stdio: ['pipe', 'pipe', 'ignore'] });
  const psSays = async (field, pid) => (await runProcess('ps', ['-o', `${field}=`, '-p', String(pid)], { env: process.env })).stdout.trim();
  try {
    const [line] = await once(keeper.supervisor.stdout, 'data');
    const unreaped = Number.parseInt(String(line), 10);
    await eventually(signal, () => psSays('comm', keeper.pid), (command) => command.endsWith('tail'), 'the keeper has become a process that never reaps its children');
    keeper.supervisor.stdin.end('exit now\n');
    await eventually(signal, () => psSays('stat', unreaped), (state) => state.startsWith('Z'), 'the child the keeper never reaps has exited');
    assert.deepEqual([signalled(unreaped, 0), await isRunning(unreaped)], [true, false]);
  } finally {
    await keeper.stop();
  }
});

test('a process that runs is answered as running, and one that has exited as not', async () => {
  const { pid, exited } = await startSupervised('/bin/sh', ['-c', 'read line'], { env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
  assert.equal(await isRunning(pid), true);
  signalled(pid, 'SIGKILL');
  await exited;
  assert.equal(await isRunning(pid), false);
});
