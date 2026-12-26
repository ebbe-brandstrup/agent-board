import { createInterface } from 'node:readline';
import { runProcess, startWatched } from './run-board.mjs';

/**
 * A stand-in for a Codex process that runs hooks as Codex 0.170.0 was measured to: each through
 * `/bin/sh -c`, the shell leading a process group of its own with the stand-in as its parent, the
 * event on standard input, and the hook counted as ended once it has exited and both its outputs
 * have closed. A hook still running at its timeout has its whole process group ended with SIGKILL,
 * as Codex ends it; a hook that ended in time leaves what it started running. It runs until it is
 * killed, as Codex's process does while its session lasts.
 */
const STAND_IN = `const { spawn } = require('node:child_process');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { command, input, timeout } = JSON.parse(line);
  const hook = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const timer = setTimeout(() => { try { process.kill(-hook.pid, 'SIGKILL'); } catch {} }, timeout * 1000);
  const printed = { stdout: '', stderr: '' };
  hook.stdout.on('data', (chunk) => { printed.stdout += chunk; });
  hook.stderr.on('data', (chunk) => { printed.stderr += chunk; });
  hook.stdin.end(input);
  hook.on('close', (status, signal) => {
    clearTimeout(timer);
    process.stdout.write(JSON.stringify({ status, signal, ...printed }) + '\\n');
  });
});
setInterval(() => {}, 60_000);`;

/**
 * Starts a stand-in Codex process (`STAND_IN`).
 *
 * @param {{ env: object, cwd: string }} how the environment and folder its hooks run in
 * @returns {Promise<{ pid: number, hook: (hook: { command: string, timeout: number }, input: string) => Promise<{ status: number | null, signal: string | null, stdout: string, stderr: string }>, kill: () => Promise<void> }>}
 *   `hook` runs one hook, a command and its timeout in seconds as a hooks file gives them, to its
 *   end, as Codex waits on it; `kill` ends the stand-in with SIGKILL,
 *   where it still runs, and waits for its exit, as a Codex process that ends
 */
export async function startCodex({ env, cwd }) {
  const codex = await startWatched(process.execPath, ['-e', STAND_IN], { env, stdio: ['pipe', 'pipe', 'ignore'], cwd });
  const ended = createInterface({ input: codex.child.stdout })[Symbol.asyncIterator]();
  return {
    pid: codex.pid,
    hook: async ({ command, timeout }, input) => {
      codex.child.stdin.write(`${JSON.stringify({ command, input, timeout })}\n`);
      return JSON.parse((await ended.next()).value);
    },
    kill: async () => {
      codex.kill('SIGKILL');
      await codex.exited;
    },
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

/**
 * Resumes every receiver started apart from its hook that watches the process `pid`, as a case's
 * cleanup does with one it may have left stopped. A receiver that ends between being found and being
 * signalled is what the cleanup wants, so it is passed over; any other refusal to signal fails.
 *
 * @param {number} pid
 */
export async function resumeReceiversWatching(pid) {
  for (const receiver of await receiversWatching(pid)) {
    try {
      process.kill(receiver, 'SIGCONT');
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error;
    }
  }
}
