import { whileBusy } from '../busy.mjs';
import { serialiseRecord } from '../records.mjs';
import { isOfOneMessage } from '../refusal.mjs';
import { isHeld, orUnavailable, whileHeld } from './record-hold.mjs';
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
 * @typedef {import('./record-reads.mjs').RecordStore} RecordStore
 * @typedef {import('../forwarder/decisions.mjs').Decision} Decision
 *
 * @typedef {object} RecordWriter
 * @property {(chooses: ((record: RecordStore) => Decision)[]) => Promise<Decision[]>} decideAll
 *   chooses each decision in turn from the record as the earlier ones left it, and records them all
 *   in one transaction, with one sync, all of them or none, and makes no commit where they record
 *   nothing (`COUNTING_CHANGES`); waits while another connection holds the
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
export function writerOf(database, { clock, signal }) {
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
