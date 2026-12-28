import { readdir, readlink, realpath } from 'node:fs/promises';
import { isRunning, runProcess } from '../run-board.mjs';
import { eventually, NO_CASE, settles } from '../../values/watchdog.mjs';

/**
 * The processes that run in a board folder: the forwarders the board's commands started, which no
 * case started and so none holds a handle to. The starter runs each in the board folder, whatever it
 * goes on to do, so one that lost the claim, failed or has not yet claimed is found as well as the one
 * that holds the lease. Nothing else a case runs has the board folder as its working folder but a
 * command a case runs there so that what it starts apart from itself is found and ended with the board.
 *
 * Linux names a process's working folder in `/proc`; elsewhere `lsof` lists the processes whose
 * working folder it is.
 *
 * @param {string} folder the board folder
 * @returns {Promise<number[]>} their process ids; none where the folder is not there
 */
export async function boardProcesses(folder) {
  const where = await realpath(folder).catch(() => undefined);
  if (where === undefined) return [];
  return process.platform === 'linux' ? workingIn(where) : listedAsWorkingIn(where);
}

async function workingIn(where) {
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const working = await Promise.all(pids.map(async (pid) => ((await readlink(`/proc/${pid}/cwd`).catch(() => undefined)) === where ? Number(pid) : undefined)));
  return working.filter((pid) => pid !== undefined);
}

/** `lsof` exits 1, saying nothing, where no process works in the folder. */
async function listedAsWorkingIn(where) {
  const { status, stdout, stderr } = await runProcess('lsof', ['-w', '-a', '-d', 'cwd', '-t', '--', where], { env: process.env });
  if (status === 1 && stdout === '' && stderr === '') return [];
  if (status !== 0) throw new Error(`lsof could not list the processes working in ${where} (exit ${status}): ${stderr}`);
  return stdout.split('\n').filter(Boolean).map(Number);
}

/**
 * Ends every process that runs in the board folder, those started while it ends included, and
 * resolves once none is left.
 */
export async function endBoardProcesses(folder) {
  await settles(NO_CASE, endedEveryOne(folder), `every process a command started in ${folder} has ended`);
}

/** Kills the processes a look finds, waits in this process for each to end, and looks again, until a look finds none. */
async function endedEveryOne(folder) {
  for (let running = await boardProcesses(folder); running.length > 0; running = await boardProcesses(folder)) {
    signalAll(running, 'SIGKILL');
    await allEnded(running);
  }
}

/** Sends `signal` to each process of `pids`, leaving out any that has ended. */
export function signalAll(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error;
    }
  }
}

/** Resolves once no process of `pids` runs. */
export async function allEnded(pids) {
  await eventually(NO_CASE, () => stillRunning(pids), (running) => running.length === 0, 'every forwarder a command started has ended');
}

/** The processes of `pids` that still run (`isRunning`). */
async function stillRunning(pids) {
  const running = await Promise.all(pids.map(isRunning));
  return pids.filter((_, at) => running[at]);
}
