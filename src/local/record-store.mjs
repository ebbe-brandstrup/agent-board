import { inTransaction, orUnavailable, whileHeld } from './record-hold.mjs';
import { readerOf } from './record-reads.mjs';
import { holdsTables, makeTables, refuseAnEarlierBuildsRecord } from './record-schema.mjs';
import { writerOf } from './record-writes.mjs';
import { loadSqlite } from './sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

/**
 * Only the forwarder opens the record, so its journal mode decides no other reader's access. The
 * rollback journal keeps an unfinished commit in one journal file beside the record, which the next
 * writer's first statement rolls back; a write-ahead log would serve the one connection as well and
 * gains nothing without readers to keep apart from the writer. Each commit is synced in full before
 * it returns.
 */
const WRITER_PRAGMAS = `PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;`;

/**
 * The board's record, one SQLite database that only the forwarder writes: every post, keyed by the
 * id its sender gave it and kept in the order it was recorded; every fact, keyed by its message and
 * kind; every refusal, keyed by the member and the name of the request it answers; and, for each
 * post, the commit that recorded its recipient's acknowledgement, and the one that recorded its read
 * fact, which recording the fact sets in the same statement. Each is stamped with the commit that
 * recorded it. A record recorded twice keeps its first form and its first commit.
 *
 * Opens the record for the forwarder, making it and its tables where there are none, with its token
 * for commit 0 where it has none.
 *
 * The writer waits for the record while another connection holds it, as `whileBusy` says, so a
 * forwarder waiting for the record still answers its stop signal.
 *
 * @param {string} file
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal, sayFault?: import('../forwarder/faults-said.mjs').SayFault }} options
 *   the clock the writer waits on, the signal that ends its wait, and what is told each row that cannot be read
 * @returns {import('./record-reads.mjs').RecordStore & import('./record-writes.mjs').RecordWriter}
 * @throws {import('./record-hold.mjs').RecordUnavailable} where another connection holds the record when it is opened
 * @throws {import('../refusal.mjs').BoardRefusal} `bad-record` for a record an earlier build made
 */
export function openRecordForWriting(file, { clock, signal, sayFault = () => {} }) {
  const database = open(file);
  try {
    orUnavailable(() => {
      database.exec(WRITER_PRAGMAS);
      refuseAnEarlierBuildsRecord(database, file);
      inTransaction(database, () => makeTables(database));
    });
  } catch (error) {
    database.close();
    throw error;
  }
  return { ...readerOf(database, sayFault), ...writerOf(database, { clock, signal, sayFault }) };
}

/**
 * Makes the record where there is none, in one transaction that holds it from before anything of it
 * is there: `beforeItIsThere` is given the record's answers, holding no commit, and its file takes its
 * first bytes only once that has settled. So what `beforeItIsThere` writes is in place before a
 * reader can find a record, and no other forwarder makes the record or writes for it meanwhile. A
 * record that is there already is left as it is.
 *
 * @param {string} file
 * @param {(record: import('./record-reads.mjs').RecordStore) => Promise<unknown>} beforeItIsThere where it rejects, no record is made
 * @throws {import('./record-hold.mjs').RecordUnavailable} where another connection holds the record, as a forwarder making it does
 */
export async function makeRecordWhereThereIsNone(file, beforeItIsThere) {
  const database = open(file);
  try {
    orUnavailable(() => database.exec(WRITER_PRAGMAS));
    await whileHeld(database, async () => {
      if (holdsTables(database)) return;
      orUnavailable(() => makeTables(database));
      await beforeItIsThere(readerOf(database, () => {}));
      orUnavailable(() => database.exec('COMMIT'));
    });
  } finally {
    database.close();
  }
}

function open(file) {
  return orUnavailable(() => new DatabaseSync(file, { timeout: 0 }));
}
