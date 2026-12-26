import { mayRecordOutcome } from '../outcomes.mjs';

/** The most facts one commit of `appendInCommits` holds, so a forwarder reports its progress however many it appends. */
export const MOST_IN_A_COMMIT = 500;

/**
 * Appends the outcomes a forwarder decided to the local board's record, of any kind it writes, a commit
 * of them at a time (`inCommits`).
 *
 * @param {import('./record-writes.mjs').RecordWriter & import('./record-reads.mjs').RecordStore} record
 *   the record, open for writing
 * @param {import('../records.mjs').Fact[]} facts each of a kind in `OUTCOME_KINDS`
 * @param {{ sayFault: import('../forwarder/faults-said.mjs').SayFault, progressed: () => Promise<void> }} told
 *   `sayFault` as `appendOutcomes` calls it; `progressed` is called after each commit
 * @returns {Promise<number>} how many it wrote
 */
export async function appendInCommits(record, facts, { sayFault, progressed }) {
  let written = 0;
  for (const together of inCommits(facts)) {
    written += await appendOutcomes(record, together, sayFault);
    await progressed();
  }
  return written;
}

/**
 * @template T
 * @param {T[]} facts
 * @returns {T[][]} the facts in their order, in groups of `MOST_IN_A_COMMIT`, the last holding what is left
 */
export function inCommits(facts) {
  return Array.from({ length: Math.ceil(facts.length / MOST_IN_A_COMMIT) }, (_, index) => facts.slice(index * MOST_IN_A_COMMIT, (index + 1) * MOST_IN_A_COMMIT));
}

/**
 * Appends outcomes in one transaction of the record, each only where the facts held of its message as
 * the transaction reads them let it be (`mayRecordOutcome`): a fact that wins over it, recorded since
 * the decision was made, or the same one another pass wrote, leaves it unwritten. So the record's commit
 * boundary, not the moment the decision was made, settles which outcome a message gets.
 *
 * A fact the record does not take, as one whose message's rows are damaged, is said to `sayFault`
 * and left unwritten, the others written all the same.
 *
 * @returns {Promise<number>} how many it wrote
 */
async function appendOutcomes(record, facts, sayFault) {
  const unlessDecided = (fact) => (held) => (mayRecordOutcome(fact.fact, held.facts(fact.about)) ? { outcome: 'recorded', records: [fact] } : SETTLED);
  const leftOut = (index, fault) => {
    sayFault(`the ${facts[index].fact} fact of ${facts[index].about}`, fault);
    return SETTLED;
  };
  const decisions = await record.decideAll(facts.map(unlessDecided), { instead: leftOut });
  return decisions.filter(({ outcome }) => outcome === 'recorded').length;
}

const SETTLED = Object.freeze({ outcome: 'settled' });
