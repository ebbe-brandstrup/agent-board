import { factTimesOf } from '../../../src/unreadable.mjs';

/**
 * The board's record as a decision looks it up (`RecordLookUp`), over values: its records by key,
 * the refusals recorded for each request, and the posts whose acknowledgement is recorded.
 *
 * @param {object[]} records posts and facts, as `newPost` and `newFact` make them
 * @param {{ owner: import('../../../src/member-id.mjs').MemberId, name: string, refusal: object }[]} [refusals]
 * @param {import('../../../src/ids.mjs').BoardId[]} [acknowledged]
 */
export const recordOf = (records, refusals = [], acknowledged = []) => ({
  post: (id) => records.find((record) => record.kind === 'post' && record.id.equals(id)),
  addressed: (id) => {
    const found = records.find((record) => record.kind === 'post' && record.id.equals(id));
    return found === undefined ? undefined : { from: found.from, to: found.to, acknowledged: acknowledged.some((each) => each.equals(id)) };
  },
  facts: (id) => factTimesOf(records.filter((record) => record.kind === 'fact' && record.about.equals(id)).map(({ fact, at }) => [fact, () => at])),
  refusal: (owner, name) => refusals.find((each) => each.owner.equals(owner) && each.name === name)?.refusal,
});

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
