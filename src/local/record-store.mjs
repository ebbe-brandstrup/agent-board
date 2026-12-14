import { whileBusy } from '../busy.mjs';
import { facts, parseRecord, serialiseRecord } from '../records.mjs';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { HELD_CODES, loadSqlite } from './sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

/**
 * Only the forwarder opens the record, so its journal mode decides no other reader's access. The
 * rollback journal keeps an unfinished commit in one journal file beside the record, which the next
 * writer's first statement rolls back; a write-ahead log would serve the one connection as well and
 * gains nothing without readers to keep apart from the writer. Each commit is synced in full before
 * it returns.
 */
const WRITER_PRAGMAS = `PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;`;

/** Whether an error says another connection holds the record now, which a writer waits out. */
const isHeld = (error) => HELD_CODES.includes(error?.errcode);

/**
 * Every change a decision records is stamped with the number of the commit that recorded it: a post,
 * a fact, a post's read and its acknowledgement, and a refusal. So what the record held at any
 * commit, and what one commit changed, are read from the record as it is now.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS posts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    reply_to TEXT,
    record TEXT NOT NULL,
    recorded_in INTEGER NOT NULL,
    acknowledged_in INTEGER,
    read_in INTEGER
  );
  CREATE INDEX IF NOT EXISTS posts_by_commit ON posts (recorded_in);
  CREATE INDEX IF NOT EXISTS unacknowledged ON posts (recipient, seq) WHERE acknowledged_in IS NULL;
  CREATE INDEX IF NOT EXISTS unread ON posts (recipient, seq) WHERE read_in IS NULL;
  CREATE INDEX IF NOT EXISTS acknowledged ON posts (acknowledged_in, recipient) WHERE acknowledged_in IS NOT NULL;
  CREATE INDEX IF NOT EXISTS read ON posts (read_in, recipient) WHERE read_in IS NOT NULL;
  CREATE TABLE IF NOT EXISTS facts (seq INTEGER PRIMARY KEY, about TEXT NOT NULL, kind TEXT NOT NULL, record TEXT NOT NULL, recorded_in INTEGER NOT NULL, UNIQUE (about, kind));
  CREATE INDEX IF NOT EXISTS facts_by_commit ON facts (recorded_in);
  CREATE TRIGGER IF NOT EXISTS a_read_settles_its_post AFTER INSERT ON facts WHEN NEW.kind = 'read'
    BEGIN UPDATE posts SET read_in = NEW.recorded_in WHERE id = NEW.about AND read_in IS NULL; END;
  CREATE TABLE IF NOT EXISTS refusals (owner TEXT NOT NULL, request TEXT NOT NULL, code TEXT NOT NULL, why TEXT NOT NULL, recorded_in INTEGER NOT NULL, PRIMARY KEY (owner, request)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS refusals_by_commit ON refusals (recorded_in);
  CREATE TABLE IF NOT EXISTS commits (only INTEGER PRIMARY KEY CHECK (only = 1), number INTEGER NOT NULL);
  INSERT OR IGNORE INTO commits (only, number) VALUES (1, 0);
`;

/** The commit a decision's writes are stamped with: the one its transaction raised the count to. */
const THIS_COMMIT = '(SELECT number FROM commits WHERE only = 1)';

/**
 * The changes a transaction makes in raising the commit count alone. A transaction whose decisions
 * change nothing more is rolled back, so every commit number names a commit that changed the record,
 * and a pass that records nothing leaves nothing to publish.
 */
const COUNTING_CHANGES = 1;

/** What a publication of one commit reads, all in one read transaction (`publicationRows`). */
const PUBLICATION = {
  commit: 'SELECT number FROM commits WHERE only = 1',
  posts: 'SELECT seq, id, sender, recipient, record FROM posts WHERE recorded_in = ? ORDER BY seq',
  facts: 'SELECT facts.seq, facts.about, facts.kind, facts.record, posts.sender, posts.recipient FROM facts JOIN posts ON posts.id = facts.about WHERE facts.recorded_in = ? ORDER BY facts.seq',
  refusals: 'SELECT owner, request, code, why FROM refusals WHERE recorded_in = ?1 ORDER BY owner, request',
  touched: `SELECT recipient FROM posts WHERE recorded_in = ?1 UNION SELECT recipient FROM posts WHERE acknowledged_in = ?1
    UNION SELECT recipient FROM posts WHERE read_in = ?1 ORDER BY recipient`,
  unread: `SELECT seq, id FROM posts WHERE recipient = ?1 AND read_in IS NULL AND recorded_in <= ?2
    UNION ALL SELECT seq, id FROM posts WHERE recipient = ?1 AND read_in > ?2 AND recorded_in <= ?2 ORDER BY seq`,
  unacknowledged: `SELECT seq, id FROM posts WHERE recipient = ?1 AND acknowledged_in IS NULL AND recorded_in <= ?2
    UNION ALL SELECT seq, id FROM posts WHERE recipient = ?1 AND acknowledged_in > ?2 AND recorded_in <= ?2 ORDER BY seq`,
};

/** How each kind of record is recorded: the statement and the values it takes from the record. */
const INSERTS = {
  post: {
    sql: `INSERT OR IGNORE INTO posts (id, sender, recipient, reply_to, record, recorded_in) VALUES (?, ?, ?, ?, ?, ${THIS_COMMIT})`,
    values: (post) => [post.id.toString(), post.from.toString(), post.to.toString(), post.replyTo?.toString() ?? null, serialiseRecord(post)],
  },
  fact: {
    sql: `INSERT OR IGNORE INTO facts (about, kind, record, recorded_in) VALUES (?, ?, ?, ${THIS_COMMIT})`,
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
 * A record that cannot be read or written now, because another connection holds it, as a forwarder
 * stopped part way through a commit does.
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
 * post, the commit that recorded its recipient's acknowledgement, and the one that recorded its read
 * fact, which recording the fact sets in the same statement. Each is stamped with the commit that
 * recorded it. A record recorded twice keeps its first form and its first commit.
 *
 * Opens the record for the forwarder, making it and its tables where there are none.
 *
 * The writer waits for the record while another connection holds it, as `whileBusy` says, so a
 * forwarder waiting for the record still answers its stop signal.
 *
 * @param {string} file
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal }} options the clock the
 *   writer waits on, and the signal that ends its wait
 * @returns {RecordStore & RecordWriter}
 * @throws {RecordUnavailable} where another connection holds the record when it is opened
 */
export function openRecordForWriting(file, { clock, signal }) {
  const database = open(file);
  try {
    orUnavailable(() => {
      database.exec(WRITER_PRAGMAS);
      inTransaction(database, () => database.exec(SCHEMA));
    });
  } catch (error) {
    database.close();
    throw error;
  }
  return { ...readerOf(database), ...writerOf(database, { clock, signal }) };
}

/**
 * @typedef {object} RecordStore the record's answers, each by key
 * @property {(id: import('../ids.mjs').BoardId) => import('../records.mjs').Post | undefined} post
 * @property {(id: import('../ids.mjs').BoardId) => { from: object, to: object, acknowledged: boolean } | undefined} addressed
 *   a post's sender and recipient, and whether its acknowledgement is recorded, read without its text
 * @property {(id: import('../ids.mjs').BoardId) => object} facts
 * @property {(owner: object, name: string) => BoardRefusal | undefined} refusal
 * @property {() => number} commitNumber the number of the record's last commit, 0 for none: every
 *   decision that records something raises it, in the transaction that records the decision
 * @property {(commit: number) => PublishedCommit} publication what a publication of the commit numbered
 *   `commit` needs, read in one read transaction
 * @property {() => void} available throws `RecordUnavailable` where another connection holds the
 *   record now, and reads nothing else: the cheapest look at whether a pass can read it
 * @property {() => void} close
 *
 * @typedef {object} PublishedCommit what one commit of the record changed, each part in record order
 * @property {number} commit
 * @property {{ seq: number, id: string, kind: 'post', sender: MemberId, recipient: MemberId, text: string }[]} posts
 *   the posts it recorded, each with its text as the record holds it
 * @property {{ seq: number, id: string, kind: string, sender: MemberId, recipient: MemberId, text: string }[]} facts
 *   the facts it recorded, each with its message's sender and recipient
 * @property {{ owner: MemberId, request: string, code: string, why: string }[]} refusals the refusals it recorded
 * @property {{ member: MemberId, unread: string[], unacknowledged: string[] }[]} heads the head, as of
 *   the commit, of each member the commit recorded a post to, or a read or acknowledgement of a post
 *   to: the ids of its unread and of its unacknowledged posts, oldest first
 *
 * @typedef {object} RecordWriter
 * @property {(chooses: ((record: RecordStore) => import('./forwarder.mjs').Decision)[]) => Promise<import('./forwarder.mjs').Decision[]>} decideAll
 *   chooses each decision in turn from the record as the earlier ones left it, and records them all
 *   in one transaction, with one sync, all of them or none, and makes no commit where they record
 *   nothing (`COUNTING_CHANGES`); waits while another connection holds the
 *   record, however long, and rejects with the abort of the writer's signal, recording nothing, where
 *   that ends the wait
 * @property {(choose: (record: RecordStore) => import('./forwarder.mjs').Decision) => Promise<import('./forwarder.mjs').Decision>} decide
 *   `decideAll` of one decision
 */

function open(file) {
  return orUnavailable(() => new DatabaseSync(file, { timeout: 0 }));
}

function readerOf(database) {
  const statements = {
    post: database.prepare('SELECT record FROM posts WHERE id = ?'),
    addressed: database.prepare('SELECT sender, recipient, acknowledged_in IS NOT NULL AS acknowledged FROM posts WHERE id = ?'),
    facts: database.prepare('SELECT record FROM facts WHERE about = ?'),
    refusal: database.prepare('SELECT code, why FROM refusals WHERE owner = ? AND request = ?'),
    available: database.prepare('SELECT 1 FROM refusals LIMIT 1'),
    publication: Object.fromEntries(Object.entries(PUBLICATION).map(([name, sql]) => [name, database.prepare(sql)])),
  };
  const read = (statement, ...keys) => orUnavailable(() => statement.all(...keys)).map(({ record }) => parseRecord(record));
  const post = (id) => read(statements.post, id.toString())[0];
  const factsOf = (id) => facts(read(statements.facts, id.toString()), id);
  return {
    available: () => {
      orUnavailable(() => statements.available.get());
    },
    post,
    facts: factsOf,
    refusal: (owner, name) => {
      const row = orUnavailable(() => statements.refusal.get(owner.toString(), name));
      return row === undefined ? undefined : new BoardRefusal(row.code, row.why);
    },
    commitNumber: () => orUnavailable(() => statements.publication.commit.get()).number,
    publication: (commit) => orUnavailable(() => inReadTransaction(database, () => publicationRows(statements.publication, commit))),
    addressed: (id) => {
      const row = orUnavailable(() => statements.addressed.get(id.toString()));
      return row === undefined ? undefined : { from: MemberId.parse(row.sender), to: MemberId.parse(row.recipient), acknowledged: row.acknowledged === 1 };
    },
    close: () => database.close(),
  };
}

function publicationRows(statements, commit) {
  const idsOf = (statement, member) => statement.all(member, commit).map(({ id }) => id);
  return {
    commit,
    posts: statements.posts.all(commit).map((row) => ({ seq: row.seq, id: row.id, kind: 'post', sender: MemberId.parse(row.sender), recipient: MemberId.parse(row.recipient), text: row.record })),
    facts: statements.facts.all(commit).map((row) => ({ seq: row.seq, id: row.about, kind: row.kind, sender: MemberId.parse(row.sender), recipient: MemberId.parse(row.recipient), text: row.record })),
    refusals: statements.refusals.all(commit).map((row) => ({ owner: MemberId.parse(row.owner), request: row.request, code: row.code, why: row.why })),
    heads: statements.touched.all(commit).map(({ recipient }) => ({
      member: MemberId.parse(recipient),
      unread: idsOf(statements.unread, recipient),
      unacknowledged: idsOf(statements.unacknowledged, recipient),
    })),
  };
}

function writerOf(database, { clock, signal }) {
  const statements = {
    counted: database.prepare('UPDATE commits SET number = number + 1 WHERE only = 1'),
    changes: database.prepare('SELECT total_changes() AS changes'),
    insert: Object.fromEntries(Object.entries(INSERTS).map(([kind, { sql }]) => [kind, database.prepare(sql)])),
    refuse: database.prepare(`INSERT OR IGNORE INTO refusals (owner, request, code, why, recorded_in) VALUES (?, ?, ?, ?, ${THIS_COMMIT})`),
    acknowledge: database.prepare(`UPDATE posts SET acknowledged_in = ${THIS_COMMIT} WHERE id = ? AND acknowledged_in IS NULL`),
  };
  const reader = readerOf(database);
  const changesSoFar = () => statements.changes.get().changes;
  const onceAvailable = (work) => whileBusy(work, { clock, signal, isBusy: isHeld });
  const decideAll = async (chooses) => {
    await onceAvailable(() => database.exec('BEGIN IMMEDIATE'));
    try {
      const before = changesSoFar();
      orUnavailable(() => statements.counted.run());
      const decisions = orUnavailable(() => chooses.map((choose) => {
        const decision = choose(reader);
        OUTCOMES[decision.outcome](statements, decision);
        return decision;
      }));
      if (changesSoFar() - before > COUNTING_CHANGES) await onceAvailable(() => database.exec('COMMIT'));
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

/** Runs `work`'s reads in one read transaction, so they read one commit of the record. */
function inReadTransaction(database, work) {
  database.exec('BEGIN');
  try {
    return work();
  } finally {
    if (database.isTransaction) database.exec('COMMIT');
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
    if (isHeld(error)) throw new RecordUnavailable(error);
    throw error;
  }
}
