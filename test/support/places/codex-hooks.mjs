import { createInterface } from 'node:readline';
import { eventually, NO_CASE } from '../values/watchdog.mjs';
import { allInTurn, runProcess, startWatched } from './run-board.mjs';

/**
 * A stand-in for a Codex process that runs hooks as Codex 0.170.0 was measured to: each through
 * `/bin/sh -c`, the shell leading a process group of its own with the stand-in as its parent, the
 * event on standard input, and the hook counted as ended once it has exited and both its outputs
 * have closed. A hook still running when the case says its timeout has come has its whole process
 * group ended with SIGKILL, as Codex ends it; a hook that ended before leaves what it started
 * running, and has nothing to end. It runs until it is killed, as Codex's process does while its session lasts.
 */
const STAND_IN = `const { spawn } = require('node:child_process');
let hook;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { command, input, timedOut } = JSON.parse(line);
  if (timedOut) return void (hook && killGroup(hook.pid));
  hook = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const printed = { stdout: '', stderr: '' };
  hook.stdout.on('data', (chunk) => { printed.stdout += chunk; });
  hook.stderr.on('data', (chunk) => { printed.stderr += chunk; });
  hook.stdin.end(input);
  hook.on('exit', () => { hook = undefined; });
  hook.on('close', (status, signal) => {
    process.stdout.write(JSON.stringify({ status, signal, ...printed }) + '\\n');
  });
});
/* A hook that has ended is no group to kill, though this process has yet to be told of its exit. */
function killGroup(pid) {
  try { process.kill(-pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
setInterval(() => {}, 60_000);`;

/**
 * Starts a stand-in Codex process (`STAND_IN`).
 *
 * @param {{ env: object, cwd: string }} how the environment and folder its hooks run in
 * @returns {Promise<{ pid: number, hook: (command: string, input: string) => Promise<{ status: number | null, signal: string | null, stdout: string, stderr: string }>, timeOut: () => void, end: () => Promise<void> }>}
 *   `hook` runs one hook, a command as a hooks file gives it, to its end, as Codex waits on it, one
 *   at a time; `timeOut` ends the hook that runs as Codex ends one at its timeout, at the moment the
 *   case calls it, so the case and not a clock decides how far the hook had come; `end`, a
 *   case's cleanup, ends the hook that still runs, the stand-in, and every receiver that watched it,
 *   one a fixture left stopped among them
 */
export async function startCodex({ env, cwd }) {
  const codex = await startWatched(process.execPath, ['-e', STAND_IN], { env, stdio: ['pipe', 'pipe', 'ignore'], cwd });
  /* A stand-in that has ended hears nothing more. Its hook fails instead, as nothing tells the hook's end. */
  codex.child.stdin.on('error', () => {});
  const ended = createInterface({ input: codex.child.stdout })[Symbol.asyncIterator]();
  const tell = (what) => codex.child.stdin.write(`${JSON.stringify(what)}\n`);
  const timeOut = () => tell({ timedOut: true });
  let running = Promise.resolve();
  return {
    pid: codex.pid,
    hook: (command, input) => {
      tell({ command, input });
      const answer = ended.next().then(({ value }) => JSON.parse(value));
      running = answer;
      return answer;
    },
    timeOut,
    end: () => allInTurn([
      timeOut,
      () => running,
      () => codex.kill('SIGKILL'),
      () => codex.exited,
      () => endReceiversWatching(codex.pid),
    ]),
  };
}

/**
 * The receivers started apart from their hooks that watch the process `pid`, as the arguments of
 * every process this host runs name it.
 *
 * @param {number} pid
 * @returns {Promise<number[]>} their process ids
 */
export async function receiversWatching(pid) {
  const { stdout } = await runProcess('ps', ['-A', '-o', 'pid=,args='], { env: process.env });
  return stdout.split('\n').filter((line) => line.includes('--harness-process') && line.includes(`"pid":${pid},`)).map((line) => Number(line.trim().split(/\s+/)[0]));
}

/** Kills every receiver that watches the process `pid`, a stopped one too, and resolves once none is left. */
async function endReceiversWatching(pid) {
  await eventually(NO_CASE, async () => {
    const left = await receiversWatching(pid);
    for (const receiver of left) killIfRunning(receiver);
    return left;
  }, (left) => left.length === 0, 'the receivers that watched the stand-in end');
}

/** A receiver may end between being listed and being signalled, which is what its killer wants. */
function killIfRunning(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}
