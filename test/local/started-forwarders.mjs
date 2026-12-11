import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { eventually, NO_CASE } from '../watchdog.mjs';

/**
 * The forwarders a command started on a board, which no case started and so none holds a handle to:
 * each names its own process in its lease record, which is where a case, and the fixture that ends
 * one at its end, finds it.
 *
 * @param {string} forwarders the board's forwarders folder
 * @returns {Promise<number[]>} the process ids the lease records there name
 */
export async function leasedForwarderPids(forwarders) {
  const names = await readdir(forwarders).catch(() => []);
  const pids = [];
  for (const name of names.filter((entry) => entry.endsWith('.json') && !entry.startsWith('.'))) {
    const record = JSON.parse(await readFile(path.join(forwarders, name), 'utf8').catch(() => 'null'));
    if (record?.pid !== undefined) pids.push(Number(record.pid));
  }
  return pids;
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
  await eventually(NO_CASE, () => pids.filter(isRunning), (running) => running.length === 0, 'every forwarder a command started has ended');
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    throw error;
  }
}
