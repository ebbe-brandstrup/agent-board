import { whileBusy } from '../busy.mjs';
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
const VIEW_FORM = 4;

/**
 * The write-ahead log lets people and tools read the view while the recorder writes it, and a
 * reader never holds the recorder back.
 */
const PRAGMAS = 'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;';

/** Each column of a post's row, by the field of a `MessageRow` it holds. */
const POST_COLUMNS = Object.freeze({
  id: 'id', place: 'place', thread: 'posted_in', sender: 'sender', recipient: 'recipient', replyTo: 'reply_to', verifiedBy: 'verified_by', recordedBy: 'recorded_by',
  project: 'project', effort: 'effort', fields: 'fields', attachments: 'attachments', filedBy: 'filed_by', at: 'at', text: 'text',
});

/** Each column of a fact's row, by the field of a `FactRow` it holds. */
const FACT_COLUMNS = Object.freeze({ id: 'id', message: 'message', kind: 'kind', number: 'number', by: 'member', at: 'at', ...Object.fromEntries(CARRIED_FIELDS.map((field) => [field, field])) });

/**
 * A post is stored as it was posted, and `messages` reads each in the thread it is in now, by the
 * last fact that filed it. So a move is one more fact, and no order a post and its moves arrive in
 * leaves a message in a thread it has left.
 */
const SCHEMA = `
  PRAGMA application_id = ${VIEW_APPLICATION_ID};
  PRAGMA user_version = ${VIEW_FORM};
  CREATE TABLE posts (id TEXT PRIMARY KEY, place INTEGER NOT NULL, posted_in TEXT NOT NULL, sender TEXT NOT NULL,
    recipient TEXT NOT NULL, reply_to TEXT, verified_by TEXT NOT NULL, recorded_by TEXT, project TEXT, effort TEXT,
    fields TEXT, attachments TEXT, filed_by TEXT, at TEXT NOT NULL, text TEXT NOT NULL);
  CREATE TABLE facts (id TEXT PRIMARY KEY, message TEXT NOT NULL, kind TEXT NOT NULL, number INTEGER, member TEXT NOT NULL,
    at TEXT NOT NULL, state TEXT, since TEXT, successor TEXT, thread TEXT, project TEXT, effort TEXT);
  CREATE INDEX facts_by_message ON facts (message, kind, number);
  CREATE VIEW messages AS SELECT id, place, coalesce((SELECT facts.thread FROM facts
    WHERE facts.message = posts.id AND facts.kind = 'filed' ORDER BY facts.number DESC LIMIT 1), posts.posted_in) AS thread,
    posted_in, sender, recipient, reply_to, verified_by, recorded_by, project, effort, fields, attachments, filed_by, at, text FROM posts;
  CREATE TABLE position (only INTEGER PRIMARY KEY CHECK (only = 1), position TEXT NOT NULL);
  CREATE TABLE unsent_spans (seq INTEGER PRIMARY KEY, span TEXT NOT NULL UNIQUE, message TEXT NOT NULL, kind TEXT NOT NULL);
`;

/** SQLite's primary result codes for a file another connection holds. */
const BUSY_CODES = new Set([5, 6]);

/**
 * The recorder's SQLite view: one row per message and per fact it was given, each with everything its
 * record carries, and where on the board it has got to, so a recorder started again goes on from
 * there. Every row is the board's: a row is keyed by its message's or its fact's id, and a row given
 * again changes nothing. `messages` gives each message in the thread it is in now, and as
 * `posted_in` the one it was posted in. Deleting the
 * file is how the view is rebuilt, by the recorder reading the board from its start.
 *
 * A view also queues the span of each message and each fact it takes for the first time until `sent`
 * says it reached a trace receiver, by the span's id, the message's or the fact's, so neither a
 * receiver that is down nor one named only later loses a span, and a record given again is not queued
 * again. A fact's span takes its trace from the thread its message was posted in, so it is queued once its message is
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
    post: database.prepare(insertOf('posts', POST_COLUMNS)),
    fact: database.prepare(insertOf('facts', FACT_COLUMNS)),
    queue: database.prepare('INSERT OR IGNORE INTO unsent_spans (span, message, kind) VALUES (?, ?, ?)'),
    held: database.prepare('SELECT 1 FROM posts WHERE id = ?'),
    factsOf: database.prepare('SELECT id, kind FROM facts WHERE message = ? ORDER BY rowid'),
    newestOfEachSender: database.prepare('SELECT id, max(place) AS place FROM posts GROUP BY sender ORDER BY place DESC'),
    newestFact: database.prepare('SELECT message FROM facts ORDER BY at DESC, message DESC LIMIT 1'),
    unsent: database.prepare('SELECT span, message, kind FROM unsent_spans ORDER BY seq LIMIT ?'),
    postOf: database.prepare(selectOf('posts', POST_COLUMNS)),
    factOf: database.prepare(selectOf('facts', FACT_COLUMNS)),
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
        const { changes } = statements.post.run(...valuesOf(row, POST_COLUMNS));
        added += changes;
        if (changes === 0) continue;
        statements.queue.run(row.id, row.id, MESSAGE_KIND);
        for (const { id, kind } of statements.factsOf.all(row.id)) statements.queue.run(id, row.id, kind);
      }
      for (const row of facts) {
        const { changes } = statements.fact.run(...valuesOf(row, FACT_COLUMNS));
        added += changes;
        if (changes > 0 && statements.held.get(row.message) !== undefined) statements.queue.run(row.id, row.message, row.kind);
      }
      statements.setPosition.run(position);
      return added;
    })),
    newestOfEachSender: () => {
      const ids = statements.newestOfEachSender.all().map(({ id }) => id);
      const fact = statements.newestFact.get()?.message;
      return ids.length > 0 || fact === undefined ? ids : [fact];
    },
    unsent: (most) => statements.unsent.all(most).map((queued) => queuedRow(statements, queued)),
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

/** A queued span's row, told apart by its kind: its message's row, or a fact's with the thread its message was posted in (`spansOf`). */
function queuedRow({ postOf, factOf }, { span, message, kind }) {
  const post = { kind: MESSAGE_KIND, ...postOf.get(message) };
  return kind === MESSAGE_KIND ? post : { ...factOf.get(span), trace: post.thread };
}

function insertOf(table, columns) {
  const names = Object.values(columns);
  return `INSERT OR IGNORE INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`;
}

/** One row by its id, each column under the name of the field it holds. */
function selectOf(table, columns) {
  return `SELECT ${Object.entries(columns).map(([field, column]) => `"${column}" AS "${field}"`).join(', ')} FROM ${table} WHERE id = ?`;
}

function valuesOf(row, columns) {
  return Object.keys(columns).map((field) => row[field]);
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
