import { whileBusy } from '../busy.mjs';
import { makeOwnFolder, requireOwnFolders } from './board-folders.mjs';
import { loadSqlite } from './sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

/** SQLite's primary result code for a file another connection holds. */
const BUSY = 5;

/**
 * Runs `work` while this process alone of the member's processes holds the member's writer lock,
 * so the member's writes of one file, each a read of it, a change and a write of it whole, follow
 * one another and none is lost to another made at once.
 *
 * The lock is SQLite's reserved lock on an empty database file in the member's state folder, which
 * the system releases with the process that held it, however it ended. Each hold opens a connection
 * of its own, so holds made at once within one process wait for each other too. Nothing is ever
 * written to the file, so a process of another user that opens it to read holds no lock that
 * keeps the member waiting. One of the member's processes stopped part way through `work` holds the
 * member's other writers until it goes on.
 *
 * @param {import('./board-folders.mjs').OwnFolders} own the member's own folders, as `ownFoldersOf` gives them
 * @param {{ clock: import('../system-clock.mjs').Clock }} options the clock the wait for the lock is made on
 * @param {() => Promise<T>} work
 * @returns {Promise<T>} what `work` gives
 * @throws what `work` throws, once the lock is let go
 * @template T
 */
export async function whileWriterLockHeld(own, { clock }, work) {
  requireOwnFolders(own);
  await makeOwnFolder(own, own.state);
  const lock = new DatabaseSync(own.writerLock, { timeout: 0 });
  try {
    await whileBusy(() => lock.exec('BEGIN IMMEDIATE'), { clock, isBusy });
    try {
      return await work();
    } finally {
      lock.exec('ROLLBACK');
    }
  } finally {
    lock.close();
  }
}

function isBusy(error) {
  return error?.code === 'ERR_SQLITE_ERROR' && (error.errcode & 0xff) === BUSY;
}
