import { mayRecordOutcome } from '../outcomes.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { memberRecordAsTheForwarderReadsIt } from './member-records.mjs';
import { wakeRecordAsRead } from './wake-records.mjs';

/**
 * What the local board answers of the messages its forwarder follows until each has an outcome, and
 * where it appends their undeliverable facts: the store `undeliverableDecided` takes.
 *
 * A message is read from its row's address columns and its delivered fact, never its post's text, so
 * a post whose text cannot be read gets its fact as any other. One whose recipient or delivered fact
 * cannot be read gets none, and the pass says why.
 *
 * @param {object} board
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} board.folder
 * @param {import('./record-writes.mjs').RecordWriter & import('./record-reads.mjs').RecordStore} board.record
 *   the record, open for writing
 * @param {import('../forwarder/faults-said.mjs').SayFault} board.sayFault
 * @returns {import('../forwarder/undeliverable-pass.mjs').UndeliverableStore}
 */
export function localUndeliverableStore({ folder, record, sayFault }) {
  return {
    postedSince: async (after = 0) => {
      const { posts, last } = record.postedSince(after);
      return { messages: posts.filter(({ to }) => to !== undefined), cursor: last };
    },
    deliveryOf: async ({ id }) => deliveryOf(record, id),
    outcomeFactsOf: async ({ id }) => record.facts(id),
    memberRecordOf: (member) => readOrWhy(() => memberRecordAsTheForwarderReadsIt(folder, member)),
    wakeRecordOf: (member) => readOrWhy(() => wakeRecordAsRead(folder, member)),
    append: (decided, progressed) => appendInCommits(record, decided.map(({ fact }) => fact), { sayFault, progressed }),
  };
}

/** The most facts one commit of `appendInCommits` holds, so a forwarder reports its progress however many it appends. */
const MOST_IN_A_COMMIT = 500;

/**
 * Appends outcomes the forwarder decided as `appendOutcomes` does, at most `MOST_IN_A_COMMIT` in each
 * transaction, however many there are.
 *
 * @param {import('./record-writes.mjs').RecordWriter & import('./record-reads.mjs').RecordStore} record
 * @param {import('../records.mjs').Fact[]} facts
 * @param {{ sayFault: import('../forwarder/faults-said.mjs').SayFault, progressed: () => Promise<void> }} told
 *   `progressed` is called after each transaction
 * @returns {Promise<number>} how many it wrote
 */
export async function appendInCommits(record, facts, { sayFault, progressed }) {
  let written = 0;
  for (let from = 0; from < facts.length; from += MOST_IN_A_COMMIT) {
    written += await appendOutcomes(record, facts.slice(from, from + MOST_IN_A_COMMIT), sayFault);
    await progressed();
  }
  return written;
}

/**
 * Appends outcomes the forwarder decided, of any kind it writes, in one transaction of the record, each only
 * where the facts held of its message as the transaction reads them let it be (`mayRecordOutcome`): a
 * fact that wins over it, recorded since the decision was made, or the same one another pass wrote,
 * leaves it unwritten. So the record's commit boundary, not the moment the decision was made, settles
 * which outcome a message gets.
 *
 * A fact the record does not take, as one whose message's rows are damaged, is said to `sayFault`
 * and left unwritten, the others written all the same.
 *
 * @param {import('./record-writes.mjs').RecordWriter & import('./record-reads.mjs').RecordStore} record
 *   the record, open for writing
 * @param {import('../records.mjs').Fact[]} facts each of a kind in `OUTCOME_KINDS`
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault
 * @returns {Promise<number>} how many it wrote
 */
export async function appendOutcomes(record, facts, sayFault) {
  if (facts.length === 0) return 0;
  const unlessDecided = (fact) => (held) => (mayRecordOutcome(fact.fact, held.facts(fact.about)) ? { outcome: 'recorded', records: [fact] } : SETTLED);
  const leftOut = (index, fault) => {
    sayFault(`the ${facts[index].fact} fact of ${facts[index].about}`, fault);
    return SETTLED;
  };
  const decisions = await record.decideAll(facts.map(unlessDecided), { instead: leftOut });
  return decisions.filter(({ outcome }) => outcome === 'recorded').length;
}

const SETTLED = Object.freeze({ outcome: 'settled' });

/** When the message was delivered, as its delivered fact says, or why the record holds none it can read. */
function deliveryOf(record, id) {
  try {
    const { delivered } = record.facts(id);
    return delivered === undefined ? { unreadable: `the record holds the post ${id} and no delivered fact of it` } : { at: delivered };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { unreadable: error.message };
  }
}

/** What `read` gives, or why it failed where it threw. */
async function readOrWhy(read) {
  try {
    return await read();
  } catch (error) {
    return { unreadable: error?.message ?? String(error) };
  }
}
