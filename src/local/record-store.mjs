import { randomBytes } from 'node:crypto';
import { whileBusy } from '../busy.mjs';
import { facts, parseRecord, serialiseRecord } from '../records.mjs';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal, isOfOneMessage, recordedRefusal } from '../refusal.mjs';
import { HELD_CODES, loadSqlite } from './sqlite.mjs';
import { PAGE_SIZE } from './views.mjs';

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
 *
 * Each post and fact also holds its ordinal in each source of a member's records it belongs to,
 * counted from 0 in the order they were recorded: a post its ordinal among its sender's posts and
 * among its recipient's, a fact its ordinal among the facts about its sender's posts and about its
 * recipient's. So a page of a source, a run of ordinals, is read by key, at a cost bounded by the page
 * and not by the member's history.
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
    read_in INTEGER,
    sent_ordinal INTEGER NOT NULL,
    received_ordinal INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS posts_by_commit ON posts (recorded_in);
  CREATE INDEX IF NOT EXISTS unacknowledged ON posts (recipient, seq) WHERE acknowledged_in IS NULL;
  CREATE INDEX IF NOT EXISTS unread ON posts (recipient, seq) WHERE read_in IS NULL;
  CREATE INDEX IF NOT EXISTS acknowledged ON posts (acknowledged_in, recipient) WHERE acknowledged_in IS NOT NULL;
  CREATE INDEX IF NOT EXISTS read ON posts (read_in, recipient) WHERE read_in IS NOT NULL;
  CREATE INDEX IF NOT EXISTS sent ON posts (sender, sent_ordinal);
  CREATE INDEX IF NOT EXISTS received ON posts (recipient, received_ordinal);
  CREATE INDEX IF NOT EXISTS received_in ON posts (recipient, recorded_in);
  CREATE INDEX IF NOT EXISTS read_by ON posts (recipient, read_in);
  CREATE INDEX IF NOT EXISTS acknowledged_by ON posts (recipient, acknowledged_in);
  CREATE TABLE IF NOT EXISTS facts (
    seq INTEGER PRIMARY KEY, about TEXT NOT NULL, kind TEXT NOT NULL, record TEXT NOT NULL, recorded_in INTEGER NOT NULL,
    sender TEXT NOT NULL, recipient TEXT NOT NULL, sender_ordinal INTEGER NOT NULL, recipient_ordinal INTEGER NOT NULL,
    UNIQUE (about, kind)
  );
  CREATE INDEX IF NOT EXISTS facts_by_commit ON facts (recorded_in);
  CREATE INDEX IF NOT EXISTS facts_sent ON facts (sender, sender_ordinal);
  CREATE INDEX IF NOT EXISTS facts_received ON facts (recipient, recipient_ordinal);
  CREATE TRIGGER IF NOT EXISTS a_read_settles_its_post AFTER INSERT ON facts WHEN NEW.kind = 'read'
    BEGIN UPDATE posts SET read_in = NEW.recorded_in WHERE id = NEW.about AND read_in IS NULL; END;
  CREATE TABLE IF NOT EXISTS refusals (owner TEXT NOT NULL, request TEXT NOT NULL, code TEXT NOT NULL, why TEXT NOT NULL, of_one_message INTEGER NOT NULL, recorded_in INTEGER NOT NULL, PRIMARY KEY (owner, request)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS refusals_by_commit ON refusals (recorded_in);
  CREATE TABLE IF NOT EXISTS commits (only INTEGER PRIMARY KEY CHECK (only = 1), number INTEGER NOT NULL);
  INSERT OR IGNORE INTO commits (only, number) VALUES (1, 0);
  CREATE TABLE IF NOT EXISTS tokens (number INTEGER PRIMARY KEY, token TEXT NOT NULL);
`;

/**
 * How many random bytes a commit's token holds. A commit's token is made when the commit is, at
 * random, so it tells this record's commit from one of the same number, and the same rows, in
 * another history of the board, as a copy of the record taken earlier and put back makes. Commit 0,
 * the record before any decision, gets its token when the record is made, so it tells this record
 * from any other made for the board, even one that holds no commit yet.
 */
const TOKEN_BYTES = 16;

const newToken = () => randomBytes(TOKEN_BYTES).toString('hex');

/** The commit a decision's writes are stamped with: the one its transaction raised the count to. */
const THIS_COMMIT = '(SELECT number FROM commits WHERE only = 1)';

/**
 * The changes a transaction makes in raising the commit count alone. A transaction whose decisions
 * change nothing more is rolled back, so every commit number names a commit that changed the record,
 * and a pass that records nothing leaves nothing to publish.
 */
const COUNTING_CHANGES = 1;

/**
 * What a publication of one commit reads (`publicationRows`). A head is read through the member's
 * outstanding posts and those settled after the commit, each by the index that holds just those, so
 * its cost follows what the member has outstanding, not its history.
 */
const PUBLICATION = {
  commit: 'SELECT number FROM commits WHERE only = 1',
  posts: 'SELECT seq, id, sender, recipient, record, sent_ordinal, received_ordinal FROM posts WHERE recorded_in = ? ORDER BY seq',
  facts: 'SELECT seq, about, kind, record, sender, recipient, sender_ordinal, recipient_ordinal FROM facts WHERE recorded_in = ? ORDER BY seq',
  refusals: 'SELECT owner, request, code, why, of_one_message FROM refusals WHERE recorded_in = ?1 ORDER BY owner, request',
  touched: `SELECT recipient FROM posts WHERE recorded_in = ?1 UNION SELECT recipient FROM posts WHERE acknowledged_in = ?1
    UNION SELECT recipient FROM posts WHERE read_in = ?1 ORDER BY recipient`,
  unread: `SELECT seq, id FROM posts INDEXED BY unread WHERE recipient = ?1 AND read_in IS NULL AND recorded_in <= ?2
    UNION ALL SELECT seq, id FROM posts INDEXED BY read_by WHERE recipient = ?1 AND read_in > ?2 AND recorded_in <= ?2 ORDER BY seq`,
  unacknowledged: `SELECT seq, id FROM posts INDEXED BY unacknowledged WHERE recipient = ?1 AND acknowledged_in IS NULL AND recorded_in <= ?2
    UNION ALL SELECT seq, id FROM posts INDEXED BY acknowledged_by WHERE recipient = ?1 AND acknowledged_in > ?2 AND recorded_in <= ?2 ORDER BY seq`,
};

/**
 * What a page of a source of a member's records reads, by the kind of record and the side of its
 * messages the member is on: the records whose ordinals in the source run from `?2` to `?3`,
 * recorded through commit `?4`, in their order.
 */
const PAGES = Object.fromEntries(['sender', 'recipient'].flatMap((of) => {
  const ordinal = { sender: ['sent_ordinal', 'sender_ordinal'], recipient: ['received_ordinal', 'recipient_ordinal'] }[of];
  return [
    [`posts ${of}`, `SELECT seq, id, 'post' AS kind, recorded_in AS 'commit' FROM posts WHERE ${of} = ?1 AND ${ordinal[0]} BETWEEN ?2 AND ?3 AND recorded_in <= ?4 ORDER BY ${ordinal[0]}`],
    [`facts ${of}`, `SELECT seq, about AS id, kind, recorded_in AS 'commit' FROM facts WHERE ${of} = ?1 AND ${ordinal[1]} BETWEEN ?2 AND ?3 AND recorded_in <= ?4 ORDER BY ${ordinal[1]}`],
  ];
}));

/** The last commit, through one, that recorded a post to a member, or a read or an acknowledgement of one: the commit of its head then. */
const LAST_TOUCH = `SELECT MAX(touched) AS 'commit' FROM (
  SELECT MAX(recorded_in) AS touched FROM posts WHERE recipient = ?1 AND recorded_in <= ?2
  UNION ALL SELECT MAX(acknowledged_in) FROM posts WHERE recipient = ?1 AND acknowledged_in <= ?2
  UNION ALL SELECT MAX(read_in) FROM posts WHERE recipient = ?1 AND read_in <= ?2)`;

/** How each kind of record is recorded: the statement and the values it takes from the record. */
const INSERTS = {
  post: {
    sql: `INSERT OR IGNORE INTO posts (id, sender, recipient, reply_to, record, recorded_in, sent_ordinal, received_ordinal) VALUES (?1, ?2, ?3, ?4, ?5, ${THIS_COMMIT},
      (SELECT COALESCE(MAX(sent_ordinal) + 1, 0) FROM posts WHERE sender = ?2), (SELECT COALESCE(MAX(received_ordinal) + 1, 0) FROM posts WHERE recipient = ?3))`,
    values: (post) => [post.id.toString(), post.from.toString(), post.to.toString(), post.replyTo?.toString() ?? null, serialiseRecord(post)],
  },
  fact: {
    sql: `INSERT OR IGNORE INTO facts (about, kind, record, recorded_in, sender, recipient, sender_ordinal, recipient_ordinal)
      SELECT ?1, ?2, ?3, ${THIS_COMMIT}, posts.sender, posts.recipient,
        (SELECT COALESCE(MAX(sender_ordinal) + 1, 0) FROM facts WHERE sender = posts.sender),
        (SELECT COALESCE(MAX(recipient_ordinal) + 1, 0) FROM facts WHERE recipient = posts.recipient)
      FROM posts WHERE posts.id = ?1`,
    values: (fact) => [fact.about.toString(), fact.fact, serialiseRecord(fact)],
  },
};

/** How each outcome of a decision is recorded. */
const OUTCOMES = {
  recorded: (statements, { records }) => {
    for (const record of records) statements.insert[record.kind].run(...INSERTS[record.kind].values(record));
  },
  acknowledged: (statements, { id }) => statements.acknowledge.run(id.toString()),
  refused: (statements, { owner, name, refusal }) => statements.refuse.run(owner.toString(), name, refusal.code, refusal.message, isOfOneMessage(refusal) ? 1 : 0),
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
 * Opens the record for the forwarder, making it and its tables where there are none, with its token
 * for commit 0 where it has none.
 *
 * The writer waits for the record while another connection holds it, as `whileBusy` says, so a
 * forwarder waiting for the record still answers its stop signal.
 *
 * @param {string} file
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal }} options the clock the
 *   writer waits on, and the signal that ends its wait
 * @returns {RecordStore & RecordWriter}
 * @throws {RecordUnavailable} where another connection holds the record when it is opened
 * @throws {BoardRefusal} `bad-record` for a record an earlier build made
 */
export function openRecordForWriting(file, { clock, signal }) {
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
  return { ...readerOf(database), ...writerOf(database, { clock, signal }) };
}

/**
 * Makes the record where there is none, in one transaction that holds it from before anything of it
 * is there: `beforeItIsThere` is given the record's answers, holding no commit, and its file takes its
 * first bytes only once that has settled. So what `beforeItIsThere` writes is in place before a
 * reader can find a record, and no other forwarder makes the record or writes for it meanwhile. A
 * record that is there already is left as it is.
 *
 * @param {string} file
 * @param {(record: RecordStore) => Promise<unknown>} beforeItIsThere where it rejects, no record is made
 * @throws {RecordUnavailable} where another connection holds the record, as a forwarder making it does
 */
export async function makeRecordWhereThereIsNone(file, beforeItIsThere) {
  const database = open(file);
  try {
    orUnavailable(() => database.exec(WRITER_PRAGMAS));
    await whileHeld(database, async () => {
      if (holdsTables(database)) return;
      orUnavailable(() => makeTables(database));
      await beforeItIsThere(readerOf(database));
      orUnavailable(() => database.exec('COMMIT'));
    });
  } finally {
    database.close();
  }
}

const holdsTables = (database) => orUnavailable(() => database.prepare('SELECT count(*) AS tables FROM sqlite_master').get()).tables > 0;

function makeTables(database) {
  database.exec(SCHEMA);
  database.prepare('INSERT OR IGNORE INTO tokens (number, token) VALUES (0, ?)').run(newToken());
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
 * @property {(commit: number, options?: { headsAsOf?: number }) => PublishedCommit} publication what a
 *   publication of the commit numbered `commit` needs, its parts of one state of the record where it is
 *   read while the record is held (`whileHeld`), its heads those of the members it touched whose head
 *   is still the commit's as of `headsAsOf`, the commit itself where not given (`headCommit`)
 * @property {(source: { records: 'posts' | 'facts', of: 'sender' | 'recipient', member: MemberId }, page: number, commit: number) => { seq: number, id: string, kind: string, commit: number }[]} sourcePage
 *   the records of page `page` of one source of a member's records, the ordinals `page * PAGE_SIZE` on
 *   for a page, recorded through `commit`, in their order, each with the commit that recorded it
 * @property {(commit: number) => string | undefined} commitToken the token the record made for the
 *   commit numbered `commit` as it made it, and for commit 0 the one it made as it was made itself;
 *   undefined for a commit it does not hold
 * @property {(member: MemberId, commit: number) => number} headCommit the commit of the member's
 *   head as of `commit`: the last, through it, that recorded a post to the member or a read or an
 *   acknowledgement of one; 0 for none
 * @property {() => void} available throws `RecordUnavailable` where another connection holds the
 *   record now, and reads nothing else: the cheapest look at whether a pass can read it
 * @property {() => void} close
 *
 * @typedef {object} PublishedCommit what one commit of the record changed, each part in record order
 * @property {number} commit
 * @property {string} token the token the record made for the commit (`commitToken`)
 * @property {{ seq: number, id: string, kind: 'post', sender: MemberId, recipient: MemberId, text: string, ordinals: { sender: number, recipient: number } }[]} posts
 *   the posts it recorded, each with its text as the record holds it and its ordinals in its sender's
 *   and its recipient's posts
 * @property {{ seq: number, id: string, kind: string, sender: MemberId, recipient: MemberId, text: string, ordinals: { sender: number, recipient: number } }[]} facts
 *   the facts it recorded, each with its message's sender and recipient and its ordinals in the facts
 *   about each's posts
 * @property {{ owner: MemberId, request: string, code: string, why: string, ofOneMessage: boolean }[]} refusals the refusals it
 *   recorded, each with whether it is of the one message asked about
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
 * @property {(work: () => Promise<T>) => Promise<T>} whileHeld does `work` holding the record for
 *   writing, so no other connection decides, publishes or makes the record until it has settled, and
 *   settles as `work` does. The operating system keeps the hold for a process that is stopped and lets
 *   it go only once the process has ended, none of its writes still under way. It does not wait:
 *   throws `RecordUnavailable`, `work` not begun, where another connection holds the record for
 *   writing. `work` reads the record and decides nothing
 * @template T
 */

/** What a record an earlier build made lacks: each a column of a table it has, and what it holds. */
const LACKING_IN_EARLIER_BUILDS = [
  { table: 'facts', column: 'recipient_ordinal', holds: "ordinals in their members' histories" },
  { table: 'refusals', column: 'of_one_message', holds: 'word of whether a refusal is of one message' },
];

/**
 * Refuses a record an earlier build made, told by a column it lacks: the board has no upgrade path,
 * so it is refused saying so rather than failing at the first statement that reads the column.
 */
function refuseAnEarlierBuildsRecord(database, file) {
  const columnsOf = database.prepare('SELECT name FROM pragma_table_info(?)');
  for (const { table, column, holds } of LACKING_IN_EARLIER_BUILDS) {
    const columns = columnsOf.all(table).map(({ name }) => name);
    if (columns.length > 0 && !columns.includes(column)) {
      throw new BoardRefusal('bad-record', `the board's record ${file} was made by an earlier build, whose records hold no ${holds}; this build does not read it, so start a new board folder`);
    }
  }
}

function open(file) {
  return orUnavailable(() => new DatabaseSync(file, { timeout: 0 }));
}

function readerOf(database) {
  const statements = {
    post: database.prepare('SELECT record FROM posts WHERE id = ?'),
    addressed: database.prepare('SELECT sender, recipient, acknowledged_in IS NOT NULL AS acknowledged FROM posts WHERE id = ?'),
    facts: database.prepare('SELECT record FROM facts WHERE about = ?'),
    refusal: database.prepare('SELECT code, why, of_one_message FROM refusals WHERE owner = ? AND request = ?'),
    available: database.prepare('SELECT 1 FROM refusals LIMIT 1'),
    publication: Object.fromEntries(Object.entries(PUBLICATION).map(([name, sql]) => [name, database.prepare(sql)])),
    pages: Object.fromEntries(Object.entries(PAGES).map(([name, sql]) => [name, database.prepare(sql)])),
    lastTouch: database.prepare(LAST_TOUCH),
    token: database.prepare('SELECT token FROM tokens WHERE number = ?'),
  };
  const headCommit = (member, commit) => orUnavailable(() => statements.lastTouch.get(member.toString(), commit)).commit ?? 0;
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
      return row === undefined ? undefined : recordedRefusal({ code: row.code, why: row.why, ofOneMessage: row.of_one_message === 1 });
    },
    commitNumber: () => orUnavailable(() => statements.publication.commit.get()).number,
    commitToken: (commit) => orUnavailable(() => statements.token.get(commit))?.token,
    sourcePage: ({ records, of, member }, page, commit) => orUnavailable(() => statements.pages[`${records} ${of}`].all(member.toString(), page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1, commit))
      .map(({ seq, id, kind, commit: recordedIn }) => ({ seq, id, kind, commit: recordedIn })),
    headCommit,
    publication: (commit, { headsAsOf = commit } = {}) => orUnavailable(() => publicationRows(statements, commit, (member) => headsAsOf === commit || headCommit(member, headsAsOf) === commit)),
    addressed: (id) => {
      const row = orUnavailable(() => statements.addressed.get(id.toString()));
      return row === undefined ? undefined : { from: MemberId.parse(row.sender), to: MemberId.parse(row.recipient), acknowledged: row.acknowledged === 1 };
    },
    close: () => database.close(),
  };
}

function publicationRows({ publication: statements, token }, commit, headKept) {
  const idsOf = (statement, member) => statement.all(member, commit).map(({ id }) => id);
  const addressed = (row) => ({ sender: MemberId.parse(row.sender), recipient: MemberId.parse(row.recipient) });
  return {
    commit,
    token: token.get(commit)?.token,
    posts: statements.posts.all(commit).map((row) => ({ seq: row.seq, id: row.id, kind: 'post', ...addressed(row), text: row.record, ordinals: { sender: row.sent_ordinal, recipient: row.received_ordinal } })),
    facts: statements.facts.all(commit).map((row) => ({ seq: row.seq, id: row.about, kind: row.kind, ...addressed(row), text: row.record, ordinals: { sender: row.sender_ordinal, recipient: row.recipient_ordinal } })),
    refusals: statements.refusals.all(commit).map((row) => ({ owner: MemberId.parse(row.owner), request: row.request, code: row.code, why: row.why, ofOneMessage: row.of_one_message === 1 })),
    heads: statements.touched.all(commit).filter(({ recipient }) => headKept(recipient)).map(({ recipient }) => ({
      member: MemberId.parse(recipient),
      unread: idsOf(statements.unread, recipient),
      unacknowledged: idsOf(statements.unacknowledged, recipient),
    })),
  };
}

function writerOf(database, { clock, signal }) {
  const statements = {
    counted: database.prepare('UPDATE commits SET number = number + 1 WHERE only = 1'),
    tokened: database.prepare(`INSERT INTO tokens (number, token) VALUES (${THIS_COMMIT}, ?)`),
    changes: database.prepare('SELECT total_changes() AS changes'),
    insert: Object.fromEntries(Object.entries(INSERTS).map(([kind, { sql }]) => [kind, database.prepare(sql)])),
    refuse: database.prepare(`INSERT OR IGNORE INTO refusals (owner, request, code, why, of_one_message, recorded_in) VALUES (?, ?, ?, ?, ?, ${THIS_COMMIT})`),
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
      if (changesSoFar() - before > COUNTING_CHANGES) {
        orUnavailable(() => statements.tokened.run(newToken()));
        await onceAvailable(() => database.exec('COMMIT'));
      }
      return decisions;
    } finally {
      if (database.isTransaction) database.exec('ROLLBACK');
    }
  };
  return {
    decideAll,
    decide: async (choose) => (await decideAll([choose]))[0],
    whileHeld: (work) => whileHeld(database, work),
  };
}

/** Does `work` in a transaction that holds the record for writing, undone unless `work` commits it. */
async function whileHeld(database, work) {
  orUnavailable(() => database.exec('BEGIN IMMEDIATE'));
  try {
    return await work();
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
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
