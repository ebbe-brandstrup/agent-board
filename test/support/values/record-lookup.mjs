import { factKey } from '../../../src/records.mjs';
import { heldFacts, heldLog } from '../../../src/unreadable.mjs';

/**
 * The board's record as a decision looks it up (`RecordLookUp`), over values: its records by key,
 * the refusals recorded for each request, and the posts whose acknowledgement is recorded.
 *
 * @param {object[]} records posts and facts, as `newPost` and `newFact` make them
 * @param {{ owner: import('../../../src/member-id.mjs').MemberId, name: string, refusal: object }[]} [refusals]
 * @param {import('../../../src/ids.mjs').BoardId[]} [acknowledged]
 */
export const recordOf = (records, refusals = [], acknowledged = []) => {
  const posts = records.filter((record) => record.kind === 'post');
  const factsAbout = (id) => records.filter((record) => record.kind === 'fact' && record.about.equals(id));
  const held = (id) => factsAbout(id).map((fact) => [factKey(fact), () => fact]);
  const wasIn = (post, thread) => post.thread.equals(thread) || factsAbout(post.id).some((fact) => fact.fact === 'filed' && fact.thread.equals(thread));
  const post = (id) => posts.find((each) => each.id.equals(id));
  return {
    post,
    addressed: (id) => {
      const found = post(id);
      return found === undefined ? undefined : { from: found.from, to: found.to, acknowledged: acknowledged.some((each) => each.equals(id)) };
    },
    facts: (id) => heldFacts(held(id)),
    log: (id) => heldLog(held(id)),
    hadPostIn: (thread, member) => posts.some((each) => wasIn(each, thread) && (each.from.equals(member) || each.to.equals(member))),
    refusal: (owner, name) => refusals.find((each) => each.owner.equals(owner) && each.name === name)?.refusal,
  };
};

/**
 * A record whose every lookup is counted.
 *
 * @param {object} record as `recordOf` makes it
 * @returns {{ record: object, lookups: () => number }} the record, and how many lookups were made in it so far
 */
export function countingLookups(record) {
  let lookups = 0;
  const counted = Object.fromEntries(Object.entries(record).map(([name, lookup]) => [name, (...args) => ((lookups += 1), lookup(...args))]));
  return { record: counted, lookups: () => lookups };
}
