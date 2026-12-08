import { whileBusy } from '../busy.mjs';
import { loadSqlite } from '../local/sqlite.mjs';
import { systemClock } from '../system-clock.mjs';
import { BoardRefusal } from '../refusal.mjs';

const { DatabaseSync } = await loadSqlite();

/**
 * The number SQLite's `application_id` holds in a recorder's view, "Bord" in ASCII, so a view is told
 * from any other database by its header rather than by the tables it happens to hold.
 */
const VIEW_APPLICATION_ID = 0x426f7264;

/**
 * The write-ahead log lets people and tools read the view while the recorder writes it, and a
 * reader never holds the recorder back.
 */
const PRAGMAS = 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;';

const SCHEMA = `
  PRAGMA application_id = ${VIEW_APPLICATION_ID};
  CREATE TABLE messages (id TEXT PRIMARY KEY, thread TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
    reply_to TEXT, verified_by TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL);
  CREATE INDEX messages_by_thread ON messages (thread, at, id);
  CREATE TABLE facts (message TEXT NOT NULL, kind TEXT NOT NULL, member TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (message, kind));
  CREATE TABLE position (only INTEGER PRIMARY KEY CHECK (only = 1), position TEXT NOT NULL);
  CREATE TABLE unsent_spans (seq INTEGER PRIMARY KEY, message TEXT NOT NULL UNIQUE);
`;

/** SQLite's primary result codes for a file another connection holds. */
const BUSY_CODES = new Set([5, 6]);

/**
 * The recorder's SQLite view: one row per message and per fact it was given, and where on the board
 * it has got to, so a recorder started again goes on from there. Every row is the board's: a row is
 * keyed by its message, or its message and kind, and a row given again changes nothing. Deleting the
 * file is how the view is rebuilt, by the recorder reading the board from its start.
 *
 * A view also queues each message it takes for the first time until `sent` says its span reached
 * a trace receiver, so neither a receiver that is down nor one named only later loses a span, and
 * a message given again is not queued again.
 *
 * `newestOfEachSender` gives the id of each sender's newest message, newest first, or, in a view
 * holding facts and no message, the message of its newest fact.
 *
 * Its writes wait for another connection holding the view, however long, on `clock` and letting other
 * work run between tries (`whileBusy`); `node:sqlite`'s own busy wait, which holds the event loop,
 * is not used. Only `signal` ends the wait, with its abort.
 *
 * @param {string} file where the view is, made where there is no file
 * @param {{ clock?: import('../system-clock.mjs').Clock, signal?: AbortSignal }} [options] the clock the
 *   waits are made on, the machine's where none is given, and the signal that ends them
 * @returns {Promise<{ file: string, position: () => string | undefined, apply: (rows: object, position: string) => Promise<number>, newestOfEachSender: () => string[],
 *   unsent: (most: number) => import('./rows.mjs').MessageRow[], sent: (ids: string[]) => Promise<void>, close: () => void }>}
 * @throws {BoardRefusal} `bad-view` for a file that is not a recorder's view, which it leaves as it is
 */
export async function openView(file, { clock = systemClock, signal } = {}) {
  const writing = (work) => whileBusy(work, { clock, signal, isBusy: isBusyError });
  const database = await writing(() => openedAsView(file));
  const statements = {
    position: database.prepare('SELECT position FROM position'),
    setPosition: database.prepare('INSERT INTO position (only, position) VALUES (1, ?) ON CONFLICT (only) DO UPDATE SET position = excluded.position'),
    message: database.prepare('INSERT OR IGNORE INTO messages (id, thread, sender, recipient, reply_to, verified_by, at, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    fact: database.prepare('INSERT OR IGNORE INTO facts (message, kind, member, at) VALUES (?, ?, ?, ?)'),
    queue: database.prepare('INSERT OR IGNORE INTO unsent_spans (message) VALUES (?)'),
    newestOfEachSender: database.prepare('SELECT id, max(at) AS at FROM messages GROUP BY sender ORDER BY at DESC, id DESC'),
    newestFact: database.prepare('SELECT message FROM facts ORDER BY at DESC, message DESC LIMIT 1'),
    unsent: database.prepare('SELECT messages.* FROM unsent_spans JOIN messages ON messages.id = unsent_spans.message ORDER BY unsent_spans.seq LIMIT ?'),
    sent: database.prepare('DELETE FROM unsent_spans WHERE message = ?'),
  };
  return {
    file,
    position: () => statements.position.get()?.position,
    /**
     * Takes rows and the position the board gave with them, all together.
     *
     * @param {{ messages: import('./rows.mjs').MessageRow[], facts: import('./rows.mjs').FactRow[] }} rows
     * @param {string} position
     * @returns {Promise<number>} how many of the rows were new to the view
     */
    apply: ({ messages, facts }, position) => writing(() => inTransaction(database, () => {
      let added = 0;
      for (const row of messages) {
        const { changes } = statements.message.run(row.id, row.thread, row.sender, row.recipient, row.replyTo, row.verifiedBy, row.at, row.text);
        added += changes;
        if (changes > 0) statements.queue.run(row.id);
      }
      for (const { message, kind, by, at } of facts) added += statements.fact.run(message, kind, by, at).changes;
      statements.setPosition.run(position);
      return added;
    })),
    newestOfEachSender: () => {
      const ids = statements.newestOfEachSender.all().map(({ id }) => id);
      const fact = statements.newestFact.get()?.message;
      return ids.length > 0 || fact === undefined ? ids : [fact];
    },
    unsent: (most) => statements.unsent.all(most).map(messageRow),
    sent: (ids) => writing(() => inTransaction(database, () => {
      for (const id of ids) statements.sent.run(id);
    })),
    close: () => database.close(),
  };
}

/** Opens the file, making the view's tables where it holds no tables at all. */
function openedAsView(file) {
  let database;
  try {
    database = new DatabaseSync(file, { timeout: 0 });
    const { application_id: id } = database.prepare('PRAGMA application_id').get();
    if (id === VIEW_APPLICATION_ID) return withPragmas(database);
    const tables = database.prepare('SELECT count(*) AS count FROM sqlite_master').get().count;
    if (id !== 0 || tables > 0) throw notAView(file, 'it holds other tables than a view’s');
    withPragmas(database);
    inTransaction(database, () => database.exec(SCHEMA));
    return database;
  } catch (error) {
    database?.close();
    if (error instanceof BoardRefusal || isBusyError(error)) throw error;
    throw notAView(file, error.message);
  }
}

function isBusyError(error) {
  return error?.code === 'ERR_SQLITE_ERROR' && BUSY_CODES.has(error.errcode & 0xff);
}

function withPragmas(database) {
  database.exec(PRAGMAS);
  return database;
}

function notAView(file, why) {
  return new BoardRefusal('bad-view', `${file} is not a recorder's view of the board (${why}); name another file, or remove it and the recorder makes it`);
}

function messageRow(row) {
  return { id: row.id, thread: row.thread, sender: row.sender, recipient: row.recipient, replyTo: row.reply_to, verifiedBy: row.verified_by, at: row.at, text: row.text };
}

function inTransaction(database, work) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
