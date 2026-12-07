import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { facts, parseRecord, serialiseRecord } from '../records.mjs';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { loadSqlite } from './sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

/**
 * How long, on the clock, the forwarder goes on trying for a record another connection holds before
 * giving up for this pass. It tries again every `WRITER_RETRY_MS` and lets other work run in
 * between, so a forwarder waiting for the record still renews its liveness record. `node:sqlite`'s
 * own busy wait is not used by the writer: it holds the event loop for as long as it waits, and it
 * counts the sleeps it asks for rather than the time that passes, so on a loaded machine it waits
 * several times its bound.
 */
export const WRITER_BUSY_BOUND_MS = 100;

const WRITER_RETRY_MS = 5;

/**
 * SQLite's extended result codes for a record another connection holds, and for a record holding a
 * decision a stopped writer left unfinished, which only a writer can roll back.
 */
const UNAVAILABLE_CODES = new Set([5, 6, 261, 262, 517, 776]);

/**
 * The rollback journal lets a reader open the record with no write access to its folder, which a
 * write-ahead log does not (its reader must write the shared-memory file), so members running as
 * other operating-system users can read it. Each commit is synced in full before it returns.
 */
const WRITER_PRAGMAS = `PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;`;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS posts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    reply_to TEXT,
    record TEXT NOT NULL,
    acknowledged INTEGER NOT NULL DEFAULT 0,
    read INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS posts_by_sender ON posts (sender, seq);
  CREATE INDEX IF NOT EXISTS unacknowledged ON posts (recipient, seq) WHERE acknowledged = 0;
  CREATE INDEX IF NOT EXISTS posts_by_recipient ON posts (recipient, seq);
  CREATE TABLE IF NOT EXISTS facts (seq INTEGER PRIMARY KEY, about TEXT NOT NULL, kind TEXT NOT NULL, record TEXT NOT NULL, UNIQUE (about, kind));
  CREATE INDEX IF NOT EXISTS unread ON posts (recipient, seq) WHERE read = 0;
  CREATE TRIGGER IF NOT EXISTS a_read_settles_its_post AFTER INSERT ON facts WHEN NEW.kind = 'read'
    BEGIN UPDATE posts SET read = 1 WHERE id = NEW.about; END;
  CREATE TABLE IF NOT EXISTS refusals (owner TEXT NOT NULL, request TEXT NOT NULL, code TEXT NOT NULL, why TEXT NOT NULL, PRIMARY KEY (owner, request)) WITHOUT ROWID;
`;

/**
 * The statement reading each source of records after a place in it: the posts, or the facts about
 * the posts, a member sent or received, each in the order recorded.
 */
const SOURCES = {
  'posts sender': 'SELECT seq, record FROM posts WHERE sender = ? AND seq > ? ORDER BY seq LIMIT ?',
  'posts recipient': 'SELECT seq, record FROM posts WHERE recipient = ? AND seq > ? ORDER BY seq LIMIT ?',
  'facts sender': 'SELECT facts.seq, facts.record FROM facts JOIN posts ON posts.id = facts.about WHERE posts.sender = ? AND facts.seq > ? ORDER BY facts.seq LIMIT ?',
  'facts recipient': 'SELECT facts.seq, facts.record FROM facts JOIN posts ON posts.id = facts.about WHERE posts.recipient = ? AND facts.seq > ? ORDER BY facts.seq LIMIT ?',
};

/** How each kind of record is recorded: the statement and the values it takes from the record. */
const INSERTS = {
  post: {
    sql: 'INSERT OR IGNORE INTO posts (id, sender, recipient, reply_to, record) VALUES (?, ?, ?, ?, ?)',
    values: (post) => [post.id.toString(), post.from.toString(), post.to.toString(), post.replyTo?.toString() ?? null, serialiseRecord(post)],
  },
  fact: {
    sql: 'INSERT OR IGNORE INTO facts (about, kind, record) VALUES (?, ?, ?)',
    values: (fact) => [fact.about.toString(), fact.fact, serialiseRecord(fact)],
  },
};

/** How each outcome of a decision is recorded. */
const OUTCOMES = {
  recorded: (statements, { records }) => {
    for (const record of records) statements.insert[record.kind].run(...INSERTS[record.kind].values(record));
  },
  acknowledged: (statements, { id }) => statements.acknowledge.run(id.toString()),
  refused: (statements, { owner, name, refusal }) => statements.refuse.run(owner.toString(), name, refusal.code, refusal.message),
  settled: () => {},
  deferred: () => {},
};

/**
 * A record that cannot be read or written now: another connection holds it beyond the wait bound,
 * or it holds a decision a stopped forwarder left unfinished, which the next writer rolls back.
 */
export class RecordUnavailable extends Error {
  constructor(cause) {
    super(`the board's record is not available now: ${cause.message}`, { cause });
    this.name = 'RecordUnavailable';
  }
}

/**
 * The board's record, one SQLite database that only the forwarder writes: every post, keyed by the
 * id its sender gave it and kept in the order it was recorded; every fact, keyed by its message and
 * kind; every refusal, keyed by the member and the name of the request it answers; and, for each
 * post, whether its recipient's acknowledgement has been recorded, and whether its read has, which
 * recording the read fact sets in the same statement. A record recorded twice keeps its
 * first form.
 *
 * Opens the record for the forwarder, making it and its tables where there are none.
 *
 * @param {string} file
 * @returns {RecordStore & RecordWriter}
 * @throws {RecordUnavailable} where another connection holds the record now
 */
export function openRecordForWriting(file) {
  const database = open(file, { busyBound: 0 });
  try {
    orUnavailable(() => {
      database.exec(WRITER_PRAGMAS);
      inTransaction(database, () => database.exec(SCHEMA));
    });
  } catch (error) {
    database.close();
    throw error;
  }
  return { ...readerOf(database), ...writerOf(database) };
}

/**
 * Opens the record for reading only, with no write to its folder or its file. A reader does not
 * wait for a writer: where another connection holds the record, the open or any read of it throws
 * `RecordUnavailable` at once, and the caller tries again on its own clock. `node:sqlite`'s busy wait
 * is not used, for the reason `WRITER_BUSY_BOUND_MS` gives.
 *
 * @param {string} file
 * @returns {RecordStore | undefined} undefined where the forwarder has not yet made the record
 * @throws {RecordUnavailable}
 */
export function openRecordForReading(file) {
  if (!existsSync(file)) return undefined;
  const database = open(file, { readOnly: true, busyBound: 0 });
  let made;
  try {
    made = orUnavailable(() => database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'refusals'").get());
  } catch (error) {
    database.close();
    throw error;
  }
  if (made === undefined) {
    database.close();
    return undefined;
  }
  return readerOf(database);
}

/**
 * @typedef {object} RecordStore the record's answers, each by key
 * @property {(id: import('../ids.mjs').BoardId) => import('./forwarder.mjs').MessageView} view
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').Post | undefined} post
 * @property {(id: import('../ids.mjs').BoardId) => { from: object, to: object, acknowledged: boolean } | undefined} addressed
 *   a post's sender and recipient, and whether its acknowledgement is recorded, read without its text
 * @property {(id: import('../ids.mjs').BoardId) => object} facts
 * @property {(owner: object, name: string) => BoardRefusal | undefined} refusal
 * @property {(member: object) => import('../records.mjs').Post[]} postsFrom the posts the member
 *   sent, in the order recorded
 * @property {(member: object) => Iterable<import('../records.mjs').Post>} unacknowledgedTo the posts
 *   to the member whose acknowledgement is not recorded, in the order recorded
 * @property {(member: object, seq: number, limit: number) => { seq: number, id: string }[]} unreadAfter
 *   at most `limit` of the posts to the member whose read is not recorded, recorded after the place
 *   `seq`, 0 for the start, each as its place and id, in the order recorded
 * @property {(source: { records: 'posts' | 'facts', of: 'sender' | 'recipient', member: object }, seq: number, limit: number) => { seq: number, record: object }[]} recordsAfter
 *   at most `limit` records of one source recorded after its place `seq`, 0 for its start, each with
 *   its place, in the order recorded: the posts the member sent or received, or the facts about them
 * @property {() => void} close
 *
 * @typedef {object} RecordWriter
 * @property {(chooses: ((record: RecordStore) => import('./forwarder.mjs').Decision)[]) => Promise<import('./forwarder.mjs').Decision[]>} decideAll
 *   chooses each decision in turn from the record as the earlier ones left it, and records them all
 *   in one transaction, with one sync, all of them or none; rejects with `RecordUnavailable` where
 *   another connection holds the record for longer than `WRITER_BUSY_BOUND_MS`, recording nothing
 * @property {(choose: (record: RecordStore) => import('./forwarder.mjs').Decision) => Promise<import('./forwarder.mjs').Decision>} decide
 *   `decideAll` of one decision
 */

function open(file, { readOnly = false, busyBound }) {
  return orUnavailable(() => new DatabaseSync(file, { readOnly, timeout: busyBound }));
}

function readerOf(database) {
  const statements = {
    post: database.prepare('SELECT record FROM posts WHERE id = ?'),
    addressed: database.prepare('SELECT sender, recipient, acknowledged FROM posts WHERE id = ?'),
    facts: database.prepare('SELECT record FROM facts WHERE about = ?'),
    refusal: database.prepare('SELECT code, why FROM refusals WHERE owner = ? AND request = ?'),
    postsFrom: database.prepare('SELECT record FROM posts WHERE sender = ? ORDER BY seq'),
    unacknowledgedTo: database.prepare('SELECT record FROM posts WHERE recipient = ? AND acknowledged = 0 ORDER BY seq'),
    unreadAfter: database.prepare('SELECT seq, id FROM posts WHERE recipient = ? AND read = 0 AND seq > ? ORDER BY seq LIMIT ?'),
    sources: Object.fromEntries(Object.entries(SOURCES).map(([source, sql]) => [source, database.prepare(sql)])),
  };
  const iterate = function* iterate(statement, key) {
    const rows = orUnavailable(() => statement.iterate(key));
    for (;;) {
      const { done, value } = orUnavailable(() => rows.next());
      if (done) return;
      yield parseRecord(value.record);
    }
  };
  const read = (statement, ...keys) => orUnavailable(() => statement.all(...keys)).map(({ record }) => parseRecord(record));
  const post = (id) => read(statements.post, id.toString())[0];
  const factsOf = (id) => facts(read(statements.facts, id.toString()), id);
  return {
    post,
    facts: factsOf,
    view: (id) => ({ post: post(id), facts: factsOf(id) }),
    refusal: (owner, name) => {
      const row = orUnavailable(() => statements.refusal.get(owner.toString(), name));
      return row === undefined ? undefined : new BoardRefusal(row.code, row.why);
    },
    postsFrom: (member) => read(statements.postsFrom, member.toString()),
    unacknowledgedTo: (member) => iterate(statements.unacknowledgedTo, member.toString()),
    unreadAfter: (member, seq, limit) => orUnavailable(() => statements.unreadAfter.all(member.toString(), seq, limit)),
    recordsAfter: ({ records, of, member }, seq, limit) => orUnavailable(() => statements.sources[`${records} ${of}`].all(member.toString(), seq, limit))
      .map((row) => ({ seq: row.seq, record: parseRecord(row.record) })),
    addressed: (id) => {
      const row = orUnavailable(() => statements.addressed.get(id.toString()));
      return row === undefined ? undefined : { from: MemberId.parse(row.sender), to: MemberId.parse(row.recipient), acknowledged: row.acknowledged === 1 };
    },
    close: () => database.close(),
  };
}

function writerOf(database) {
  const statements = {
    insert: Object.fromEntries(Object.entries(INSERTS).map(([kind, { sql }]) => [kind, database.prepare(sql)])),
    refuse: database.prepare('INSERT OR IGNORE INTO refusals (owner, request, code, why) VALUES (?, ?, ?, ?)'),
    acknowledge: database.prepare('UPDATE posts SET acknowledged = 1 WHERE id = ?'),
  };
  const reader = readerOf(database);
  const decideAll = async (chooses) => {
    const deadline = Date.now() + WRITER_BUSY_BOUND_MS;
    await onceAvailable(() => database.exec('BEGIN IMMEDIATE'), deadline);
    try {
      const decisions = orUnavailable(() => chooses.map((choose) => {
        const decision = choose(reader);
        OUTCOMES[decision.outcome](statements, decision);
        return decision;
      }));
      await onceAvailable(() => database.exec('COMMIT'), deadline);
      return decisions;
    } finally {
      if (database.isTransaction) database.exec('ROLLBACK');
    }
  };
  return {
    decideAll,
    decide: async (choose) => (await decideAll([choose]))[0],
  };
}

/**
 * Does `work` once the record is available for it, trying again while another connection holds the
 * record, until `deadline`. A commit that finds a reader still reading stays pending and is tried
 * again, so it waits for that reader to finish.
 */
async function onceAvailable(work, deadline) {
  for (;;) {
    try {
      return work();
    } catch (error) {
      if (!UNAVAILABLE_CODES.has(error?.errcode)) throw error;
      if (Date.now() >= deadline) throw new RecordUnavailable(error);
    }
    await sleep(WRITER_RETRY_MS);
  }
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

function orUnavailable(work) {
  try {
    return work();
  } catch (error) {
    if (UNAVAILABLE_CODES.has(error?.errcode)) throw new RecordUnavailable(error);
    throw error;
  }
}
