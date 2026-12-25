import { whileBusy } from '../busy.mjs';
import { BoardId } from '../ids.mjs';
import { loadSqlite } from '../local/sqlite.mjs';
import { CARRIED_FIELDS } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { MESSAGE_KIND } from './rows.mjs';

const { DatabaseSync } = await loadSqlite();

/**
 * The number SQLite's `application_id` holds in a recorder's view, "Bord" in ASCII, so a view is told
 * from any other database by its header rather than by the tables it happens to hold.
 */
const VIEW_APPLICATION_ID = 0x426f7264;

/**
 * The form of the view this recorder writes, held in SQLite's `user_version`. A view of any other
 * form is refused rather than read, as the view has no upgrade path: it is rebuilt from the board by
 * removing it. A change to what the view stores changes this value.
 */
const VIEW_FORM = 2;

/**
 * The write-ahead log lets people and tools read the view while the recorder writes it, and a
 * reader never holds the recorder back.
 */
const PRAGMAS = 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;';

const SCHEMA = `
  PRAGMA application_id = ${VIEW_APPLICATION_ID};
  PRAGMA user_version = ${VIEW_FORM};
  CREATE TABLE messages (id TEXT PRIMARY KEY, place INTEGER NOT NULL, thread TEXT NOT NULL, sender TEXT NOT NULL,
    recipient TEXT NOT NULL, reply_to TEXT, verified_by TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL);
  CREATE INDEX messages_by_thread ON messages (thread, place);
  CREATE TABLE facts (message TEXT NOT NULL, kind TEXT NOT NULL, member TEXT NOT NULL, at TEXT NOT NULL, state TEXT, since TEXT,
    PRIMARY KEY (message, kind));
  CREATE TABLE position (only INTEGER PRIMARY KEY CHECK (only = 1), position TEXT NOT NULL);
  CREATE TABLE unsent_spans (seq INTEGER PRIMARY KEY, span TEXT NOT NULL UNIQUE, message TEXT NOT NULL, kind TEXT NOT NULL);
`;

/** SQLite's primary result codes for a file another connection holds. */
const BUSY_CODES = new Set([5, 6]);

/**
 * The recorder's SQLite view: one row per message and per fact it was given, an undeliverable fact's
 * with the state and since it carries, and where on the board
 * it has got to, so a recorder started again goes on from there. Every row is the board's: a row is
 * keyed by its message, or its message and kind, and a row given again changes nothing. Deleting the
 * file is how the view is rebuilt, by the recorder reading the board from its start.
 *
 * A view also queues the span of each message and each fact it takes for the first time until `sent`
 * says it reached a trace receiver, by the span's id, the message's or the fact's, so neither a
 * receiver that is down nor one named only later loses a span, and a record given again is not queued
 * again. A fact's span takes its trace from its message's thread, so it is queued once its message is
 * in the view: with the fact where the message is there already, and otherwise after the message, as
 * it arrives. So the queue holds only spans that can be sent, and a fact whose message never reaches
 * the view, as one the board cannot read, queues nothing.
 *
 * Each message row keeps its place in the board's order of posts, by which a thread reads back in
 * the order the board took it, whatever the clocks that wrote its times said.
 *
 * `newestOfEachSender` gives the id of each sender's newest message in the board's order, newest
 * first, or, in a view holding facts and no message, the message of its newest fact.
 *
 * Its writes wait for another connection holding the view as `whileBusy` says.
 *
 * @param {string} file where the view is, made where there is no file
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal }} options the clock the
 *   waits are made on, and the signal that ends them
 * @returns {Promise<{ file: string, position: () => string | undefined, apply: (rows: object, position: string) => Promise<number>, newestOfEachSender: () => string[],
 *   unsent: (most: number) => (import('./rows.mjs').MessageRow | import('./spans.mjs').FactSpanRow)[], sent: (ids: string[]) => Promise<void>, close: () => void }>}
 * @throws {BoardRefusal} `bad-view` for a file that is not a recorder's view, or is one of another
 *   form than this recorder writes, which it leaves as it is
 */
export async function openView(file, { clock, signal }) {
  const writing = (work) => whileBusy(work, { clock, signal, isBusy: isBusyError });
  const database = await writing(() => openedAsView(file));
  const statements = {
    position: database.prepare('SELECT position FROM position'),
    setPosition: database.prepare('INSERT INTO position (only, position) VALUES (1, ?) ON CONFLICT (only) DO UPDATE SET position = excluded.position'),
    message: database.prepare('INSERT OR IGNORE INTO messages (id, place, thread, sender, recipient, reply_to, verified_by, at, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    fact: database.prepare('INSERT OR IGNORE INTO facts (message, kind, member, at, state, since) VALUES (?, ?, ?, ?, ?, ?)'),
    queue: database.prepare('INSERT OR IGNORE INTO unsent_spans (span, message, kind) VALUES (?, ?, ?)'),
    held: database.prepare('SELECT 1 FROM messages WHERE id = ?'),
    factsOf: database.prepare('SELECT kind FROM facts WHERE message = ? ORDER BY rowid'),
    newestOfEachSender: database.prepare('SELECT id, max(place) AS place FROM messages GROUP BY sender ORDER BY place DESC'),
    newestFact: database.prepare('SELECT message FROM facts ORDER BY at DESC, message DESC LIMIT 1'),
    unsent: database.prepare(`SELECT unsent_spans.span, unsent_spans.kind AS span_kind, messages.*, facts.member, facts.at AS fact_at,
        ${CARRIED_FIELDS.map((field) => `facts.${field}`).join(', ')}
      FROM unsent_spans JOIN messages ON messages.id = unsent_spans.message
      LEFT JOIN facts ON facts.message = unsent_spans.message AND facts.kind = unsent_spans.kind
      ORDER BY unsent_spans.seq LIMIT ?`),
    sent: database.prepare('DELETE FROM unsent_spans WHERE span = ?'),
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
        const { changes } = statements.message.run(row.id, row.place, row.thread, row.sender, row.recipient, row.replyTo, row.verifiedBy, row.at, row.text);
        added += changes;
        if (changes === 0) continue;
        statements.queue.run(row.id, row.id, MESSAGE_KIND);
        for (const { kind } of statements.factsOf.all(row.id)) statements.queue.run(BoardId.parse(row.id).factId(kind), row.id, kind);
      }
      for (const { id, message, kind, by, at, state, since } of facts) {
        const { changes } = statements.fact.run(message, kind, by, at, state, since);
        added += changes;
        if (changes > 0 && statements.held.get(message) !== undefined) statements.queue.run(id, message, kind);
      }
      statements.setPosition.run(position);
      return added;
    })),
    newestOfEachSender: () => {
      const ids = statements.newestOfEachSender.all().map(({ id }) => id);
      const fact = statements.newestFact.get()?.message;
      return ids.length > 0 || fact === undefined ? ids : [fact];
    },
    unsent: (most) => statements.unsent.all(most).map(queuedRow),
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
    if (id === VIEW_APPLICATION_ID) return withPragmas(refusedUnlessThisForm(database, file));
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

/** The view `database` holds, where it is of the form this recorder writes. */
function refusedUnlessThisForm(database, file) {
  const { user_version: form } = database.prepare('PRAGMA user_version').get();
  if (form === VIEW_FORM) return database;
  throw new BoardRefusal('bad-view', `${file} is a recorder's view of another form (${form}) than this recorder writes (${VIEW_FORM}), such as one an earlier build made; remove it, with the -wal and -shm files beside it, and the recorder makes it again from the board, or name another file`);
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

/** A queued span's row, told apart by its kind: its message's row, or a fact's with its message's thread (`spansOf`). */
function queuedRow(row) {
  if (row.span_kind === MESSAGE_KIND) return messageRow(row);
  const carried = Object.fromEntries(CARRIED_FIELDS.map((field) => [field, row[field]]));
  return { id: row.span, message: row.id, kind: row.span_kind, by: row.member, at: row.fact_at, ...carried, thread: row.thread };
}

function messageRow(row) {
  return { kind: MESSAGE_KIND, id: row.id, place: row.place, thread: row.thread, sender: row.sender, recipient: row.recipient, replyTo: row.reply_to, verifiedBy: row.verified_by, at: row.at, text: row.text };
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
