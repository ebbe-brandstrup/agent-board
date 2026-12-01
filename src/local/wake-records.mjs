import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BoardRefusal } from '../refusal.mjs';
import { EMPTY_WAKE_RECORD, parseWakeRecord, serialiseWakeRecord } from '../wake-record.mjs';
import { makeBoardFolder } from './files.mjs';
import { loadSqlite } from './sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

/**
 * How long, on the clock, an operation goes on trying for a file another of the member's processes
 * is writing, trying again every `BUSY_RETRY_MS` and letting other work run in between. A writer
 * holds the file for one statement on one small row, so the bound only has to outlast a writer the
 * machine's load keeps waiting. `node:sqlite`'s own busy wait is not used: it holds the event loop,
 * and on a loaded machine it waits several times its bound.
 */
const BUSY_BOUND_MS = 30_000;
const BUSY_RETRY_MS = 5;

/**
 * The write-ahead log lets a writer commit while another of the member's processes is part way
 * through a read, even one stopped there, which a rollback journal does not. Every reader is the
 * member itself, so the log's shared-memory file, which a reader writes, is the member's own. Each
 * commit is synced in full before it returns.
 */
const PRAGMAS = 'PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;';

const SCHEMA = 'CREATE TABLE IF NOT EXISTS wake_record (only INTEGER PRIMARY KEY CHECK (only = 1), version INTEGER NOT NULL, record TEXT NOT NULL)';

/** SQLite's primary result codes for a file another connection holds, and for a file that is not a database. */
const BUSY_CODES = new Set([5, 6]);
const NOT_A_DATABASE = 26;

/**
 * A member's wake record on the local board (`wake-record.mjs`): one row of a database file in the
 * member's state folder, which only the member writes, holding the record whole and its version. A
 * commit names the version it was changed from and writes the next one in a single statement that
 * changes the row only where it still holds that version, so of commits on one version exactly one
 * succeeds, and a commit on a version any later commit has passed over changes nothing. A version is
 * never removed or reused, so no cleanup can make a passed-over version current again, and nothing
 * is written beside the database but SQLite's own log.
 *
 * A process keeps one connection to the file for as long as the file at its path is the one it opened. Opening the file where no
 * process has it open, and closing the last connection, take a lock every other connection waits
 * on, so a receiver that opened and closed the file at each look held the member's other receivers
 * whenever it was stopped or starved at that moment.
 *
 * Every operation refuses `bad-record` for a file that is not such a database, and for a record whose
 * text the board did not write. One that finds the file held by another of the member's processes
 * for longer than `BUSY_BOUND_MS`, as by a writer stopped part way through its statement, refuses
 * `no-board`, naming the record and what holds it, as an unavailable board record is refused.
 */

/**
 * @param {string} file the member's wake record file
 * @param {{ busyBound?: number }} [options] how long to wait for another process holding the file
 * @returns {Promise<{ record: import('../wake-record.mjs').WakeRecord, version: number }>} the record,
 *   and its version, -1 where none was ever committed
 */
export async function readWakeRecord(file, { busyBound = BUSY_BOUND_MS } = {}) {
  if (!existsSync(file)) return { record: EMPTY_WAKE_RECORD, version: -1 };
  const row = await withDatabase(file, busyBound, (database) => tableRow(database));
  return row === undefined ? { record: EMPTY_WAKE_RECORD, version: -1 } : { record: parseWakeRecord(row.record), version: Number(row.version) };
}

/**
 * Commits `record` as the version after `version`.
 *
 * @param {{ root: string, file: string }} where the board folder, and the member's wake record file in it
 * @param {number} version the version the record was changed from, -1 for none
 * @param {import('../wake-record.mjs').WakeRecord} record
 * @param {{ busyBound?: number }} [options] how long to wait for another process holding the file
 * @returns {Promise<boolean>} true once committed; false, writing nothing, where the record is no
 *   longer at `version`
 */
export async function commitWakeRecord({ root, file }, version, record, { busyBound = BUSY_BOUND_MS } = {}) {
  await makeBoardFolder(root, path.dirname(file));
  const text = serialiseWakeRecord(record);
  return withDatabase(file, busyBound, (database) => {
    const { changes } = version === -1
      ? database.prepare('INSERT INTO wake_record (only, version, record) VALUES (1, 0, ?) ON CONFLICT DO NOTHING').run(text)
      : database.prepare('UPDATE wake_record SET version = version + 1, record = ? WHERE only = 1 AND version = ?').run(text, version);
    return Number(changes) === 1;
  });
}

function tableRow(database) {
  return database.prepare('SELECT version, record FROM wake_record WHERE only = 1').get();
}

/**
 * @returns {Promise<T>} what `work` gives with the database open; tried again while another process
 *   holds the file, up to `busyBound` milliseconds
 * @throws {BoardRefusal} `bad-record` where the file is not a database; `no-board`, as for the
 *   board's own record, where another process holds it past `busyBound`
 * @template T
 */
async function withDatabase(file, busyBound, work) {
  const giveUpAt = Date.now() + busyBound;
  for (;;) {
    try {
      return onceOpen(file, work);
    } catch (error) {
      if (!isBusy(error)) throw error;
      if (Date.now() >= giveUpAt) throw new BoardRefusal('no-board', `the member's wake record ${file} is held by another of the member's processes, for longer than ${busyBound} ms`);
    }
    await sleep(BUSY_RETRY_MS);
  }
}

/**
 * Each file's connection in this process, opened at its first use and kept while the file at its
 * path is the one it opened: a folder removed and made again under a running process holds another
 * file, which the process then opens, so one member never has two records.
 */
const connections = new Map();

function onceOpen(file, work) {
  try {
    return work(connectionTo(file));
  } catch (error) {
    if (primaryCode(error) === NOT_A_DATABASE) {
      forget(file);
      throw new BoardRefusal('bad-record', `the member's wake record ${file} is not a database the board wrote`);
    }
    throw error;
  }
}

function connectionTo(file) {
  const held = connections.get(file);
  if (held !== undefined && isTheFileAt(file, held.identity)) return held.database;
  forget(file);
  const database = new DatabaseSync(file, { timeout: 0 });
  try {
    database.exec(PRAGMAS);
    database.exec(SCHEMA);
  } catch (error) {
    database.close();
    throw error;
  }
  connections.set(file, { database, identity: identityOf(file) });
  return database;
}

function identityOf(file) {
  const { dev, ino } = statSync(file);
  return { dev, ino };
}

function isTheFileAt(file, { dev, ino }) {
  const now = statSync(file, { throwIfNoEntry: false });
  return now !== undefined && now.dev === dev && now.ino === ino;
}

function forget(file) {
  connections.get(file)?.database.close();
  connections.delete(file);
}

function isBusy(error) {
  return BUSY_CODES.has(primaryCode(error));
}

function primaryCode(error) {
  return error?.code === 'ERR_SQLITE_ERROR' ? error.errcode & 0xff : undefined;
}
