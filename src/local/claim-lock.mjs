import path from 'node:path';
import { whileBusy } from '../busy.mjs';
import { loadSqlite } from './sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

/** The file in the board's forwarders folder whose write lock is the claim lock. It holds no data. */
export const CLAIM_LOCK_FILE = 'claim.lock';

/** SQLite's extended result codes for a file another connection holds. */
const HELD_CODES = new Set([5, 6, 261, 262, 517]);

/**
 * Runs `work` while holding the board's claim lock, the right to write forwarders' lease records.
 *
 * The lock is a write transaction (`BEGIN IMMEDIATE`) on a file in the forwarders folder that
 * nothing is ever written to. SQLite grants it to one connection at a time, in this process as in
 * others, and the operating system drops it when its holder's process ends, however it ends, so
 * there is no stale lock to break. A claimant that finds it held waits for it on the clock it is
 * given, as `whileBusy` says, and is the only one that waits: the lock is held for one claim or one
 * renewal, never for a forwarder's run.
 *
 * @template T
 * @param {string} folder the board's forwarders folder, which exists
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal }} options the clock the
 *   wait runs on, and the signal that ends it
 * @param {() => Promise<T>} work
 * @returns {Promise<T>} what `work` resolves to, the lock let go
 * @throws what `work` throws; an `AbortError` once `signal` aborts while the lock is waited for
 */
export async function underClaimLock(folder, { clock, signal }, work) {
  const database = new DatabaseSync(path.join(folder, CLAIM_LOCK_FILE), { timeout: 0 });
  try {
    await whileBusy(() => database.exec('BEGIN IMMEDIATE'), { clock, signal, isBusy: (error) => HELD_CODES.has(error?.errcode) });
    return await work();
  } finally {
    database.close();
  }
}
