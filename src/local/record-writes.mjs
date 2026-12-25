import { whileBusy } from '../busy.mjs';
import { factKey, isSettledAsRecorded, serialiseRecord } from '../records.mjs';
import { isOfOneMessage } from '../refusal.mjs';
import { isHeld, orUnavailable, whileHeld } from './record-hold.mjs';
import { isPlaceRead, NEXT_SEQ, nextOrdinal } from './record-numbers.mjs';
import { readerOf } from './record-reads.mjs';
import { newToken } from './record-schema.mjs';

/** The commit a decision's writes are stamped with: the one its transaction raised the count to. */
const THIS_COMMIT = '(SELECT number FROM commits WHERE only = 1)';

/**
 * The changes a transaction makes in raising the commit count alone. A transaction whose decisions
 * change nothing more is rolled back, so every commit number names a commit that changed the record,
 * and a pass that records nothing leaves nothing to publish.
 */
const COUNTING_CHANGES = 1;

/**
 * Each kind of row a decision writes: its statement, the values it takes from what it is written
 * from, and whether the row takes a place in the record's order (`seq`). Every one is run by `rowWritten`,
 * which holds each to changing one row, at a place a board reads where it takes one.
 */
const ROWS = {
  post: {
    sql: `INSERT INTO posts (seq, id, sender, recipient, reply_to, thread, record, recorded_in, acknowledged_in, sent_ordinal, received_ordinal)
      VALUES (${NEXT_SEQ}, ?1, ?2, ?3, ?4, ?5, ?6, ${THIS_COMMIT}, CASE WHEN ?7 THEN ${THIS_COMMIT} END, ${nextOrdinal('posts', 'sent_ordinal', 'sender', '?2')}, ${nextOrdinal('posts', 'received_ordinal', 'recipient', '?3')})`,
    values: (post) => [post.id.toString(), post.from.toString(), post.to.toString(), post.replyTo?.toString() ?? null, post.thread.toString(), serialiseRecord(post), isSettledAsRecorded(post) ? 1 : 0],
    placed: true,
  },
  fact: {
    sql: `INSERT INTO facts (seq, about, kind, thread, record, recorded_in, sender, recipient, sender_ordinal, recipient_ordinal)
      SELECT ${NEXT_SEQ}, ?1, ?2, ?3, ?4, ${THIS_COMMIT}, posts.sender, posts.recipient,
        ${nextOrdinal('facts', 'sender_ordinal', 'sender', 'posts.sender')}, ${nextOrdinal('facts', 'recipient_ordinal', 'recipient', 'posts.recipient')}
      FROM posts WHERE posts.id = ?1`,
    values: (fact) => [fact.about.toString(), factKey(fact), fact.thread?.toString() ?? null, serialiseRecord(fact)],
    placed: true,
  },
  acknowledgement: {
    sql: `UPDATE posts SET acknowledged_in = ${THIS_COMMIT} WHERE id = ? AND acknowledged_in IS NULL`,
    values: ({ id }) => [id.toString()],
  },
  refusal: {
    sql: `INSERT INTO refusals (owner, request, code, why, of_one_message, recorded_in) VALUES (?, ?, ?, ?, ?, ${THIS_COMMIT})`,
    values: ({ owner, name, refusal }) => [owner.toString(), name, refusal.code, refusal.message, isOfOneMessage(refusal) ? 1 : 0],
  },
};

/** The rows each outcome of a decision writes, each as its kind of row and what it is written from. */
const OUTCOMES = {
  recorded: ({ records }) => records.map((record) => [record.kind, record]),
  acknowledged: (decision) => [['acknowledgement', decision]],
  refused: (decision) => [['refusal', decision]],
  settled: () => [],
  deferred: () => [],
};

/** A decision's write that the record did not take, as one whose row collides with a row already there, or that changed no row. */
export class NotRecorded extends Error {
  constructor(what, cause) {
    super(`the board's record did not take the ${what} a decision wrote${cause === undefined ? ', which changed nothing' : `: ${cause.message}`}. The record is damaged, as no record the board writes refuses its own decision: put back a copy of the board's record taken before the damage, or start a new board folder`, { cause });
    this.name = 'NotRecorded';
  }
}

/** SQLite's primary result code for a write a constraint refused. */
const SQLITE_CONSTRAINT = 19;

/**
 * Throws `NotRecorded` unless the statement of a row of `kind`, whose result is `result`, changed one
 * row, and, for a row that takes a place, took one a board reads, as it does not where the record has
 * no place left.
 */
function landed(kind, result) {
  if (result.changes !== 1) throw new NotRecorded(kind);
  if (ROWS[kind].placed && !isPlaceRead(result.lastInsertRowid)) {
    throw new NotRecorded(kind, new Error(`it took place ${result.lastInsertRowid}, past every place a board reads, so the record has no place left for it`));
  }
}

/** What `write` does, or `NotRecorded` thrown in place of a constraint's refusal of it. */
function constrained(write, what) {
  try {
    return write();
  } catch (error) {
    if ((error?.errcode & 0xff) === SQLITE_CONSTRAINT) throw new NotRecorded(what, error);
    throw error;
  }
}

/**
 * @typedef {import('./record-reads.mjs').RecordStore} RecordStore
 * @typedef {import('../forwarder/decisions.mjs').Decision} Decision
 *
 * @typedef {object} RecordWriter
 * @property {(chooses: ((record: RecordStore) => Decision)[], options?: { instead?: (index: number, fault: NotRecorded) => Decision }) => Promise<Decision[]>} decideAll
 *   chooses each decision in turn from the record as the earlier ones left it, and records them all
 *   in one transaction, with one sync, all of them or none, and makes no commit where they record
 *   nothing (`COUNTING_CHANGES`). A decision whose write the record does not take whole, a row of it
 *   colliding with one there or changing nothing, writes nothing of it: where `instead` is given, the
 *   decision `instead` gives for that choice's index is written in its place, the others going on,
 *   and otherwise the `NotRecorded` is thrown and nothing is recorded. It waits while another connection holds the
 *   record, however long, and rejects with the abort of the writer's signal, recording nothing, where
 *   that ends the wait
 * @property {(choose: (record: RecordStore) => Decision) => Promise<Decision>} decide
 *   `decideAll` of one decision
 * @property {(work: () => Promise<T>) => Promise<T>} whileHeld does `work` holding the record for
 *   writing, so no other connection decides, publishes or makes the record until it has settled, and
 *   settles as `work` does. The operating system keeps the hold for a process that is stopped and lets
 *   it go only once the process has ended, none of its writes still under way. It does not wait:
 *   throws `RecordUnavailable`, `work` not begun, where another connection holds the record for
 *   writing. `work` reads the record and decides nothing
 * @template T
 */

/** @returns {RecordWriter} what decides on the record `database` holds, as `openRecordForWriting` opened it */
export function writerOf(database, { clock, signal, sayFault }) {
  const statements = {
    counted: database.prepare('UPDATE commits SET number = number + 1 WHERE only = 1'),
    tokened: database.prepare(`INSERT INTO tokens (number, token) VALUES (${THIS_COMMIT}, ?)`),
    changes: database.prepare('SELECT total_changes() AS changes'),
    rows: Object.fromEntries(Object.entries(ROWS).map(([kind, { sql }]) => [kind, database.prepare(sql)])),
  };
  /** Writes one row of a decision, held to `landed`. */
  const rowWritten = ([kind, from]) => landed(kind, constrained(() => statements.rows[kind].run(...ROWS[kind].values(from)), kind));
  const reader = readerOf(database, sayFault);
  const changesSoFar = () => statements.changes.get().changes;
  const onceAvailable = (work) => whileBusy(work, { clock, signal, isBusy: isHeld });
  /** Writes `decision` whole, or nothing of it, throwing `NotRecorded` where the record does not take it. */
  const writtenWhole = (decision) => {
    database.exec('SAVEPOINT decision');
    try {
      OUTCOMES[decision.outcome](decision).forEach(rowWritten);
      database.exec('RELEASE decision');
    } catch (error) {
      database.exec('ROLLBACK TO decision');
      database.exec('RELEASE decision');
      throw error;
    }
    return decision;
  };
  const recordedOrInstead = (decision, instead) => {
    try {
      return writtenWhole(decision);
    } catch (error) {
      if (!(error instanceof NotRecorded) || instead === undefined) throw error;
      return writtenWhole(instead(error));
    }
  };
  const decideAll = async (chooses, { instead } = {}) => {
    await onceAvailable(() => database.exec('BEGIN IMMEDIATE'));
    try {
      reader.commitNumber();
      const before = changesSoFar();
      orUnavailable(() => statements.counted.run());
      const decisions = orUnavailable(() => chooses.map((choose, index) => recordedOrInstead(choose(reader), instead && ((fault) => instead(index, fault)))));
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
