import { retiredMembers } from '../grants.mjs';
import { newFact } from '../records.mjs';

/**
 * @typedef {import('../ids.mjs').BoardId} BoardId
 * @typedef {import('../member-id.mjs').MemberId} MemberId
 * @typedef {{ member: MemberId, successor: MemberId }} Retirement
 * @typedef {{ id: BoardId, to: MemberId }} UnreadMessage a message by its id and recipient, with whatever
 *   else its board's store keeps of it
 * @typedef {object} ReturnStore what a board answers of its members' unread messages, and where it appends
 *   their returned facts
 * @property {(members: MemberId[], progressed: () => Promise<void>) => Promise<UnreadMessage[]>} unreadOf
 *   the messages to `members` that are unread (`isUnread`), without their text, calling `progressed` after
 *   each ask of the board that the messages' number makes grow
 * @property {(decided: { fact: import('../records.mjs').Fact, message: UnreadMessage }[], progressed: () => Promise<void>) => Promise<number>} append
 *   appends each fact at the board's commit boundary only where no read of its message is held there, and
 *   leaves no message whose fact it wrote, or whose read is held, among its member's unread ones. It calls
 *   `progressed` as it goes, however many facts there are, and answers how many it wrote. A fact the board
 *   cannot take is said, and its message stays unread
 */

/**
 * The returned facts of a retired member's unread messages, one for each, by its recipient.
 *
 * @param {{ unread: UnreadMessage[], successor: MemberId, now: string }} input `successor` takes the
 *   recipient's place; `now` is the facts' time, as `newFact` takes it
 * @returns {import('../records.mjs').Fact[]} in the order of `unread`
 */
export function returnedFacts({ unread, successor, now }) {
  return unread.map(({ id, to }) => newFact({ fact: 'returned', about: id, by: to, at: now, successor }));
}

/**
 * The retirements a forwarder's run has settled: those whose member's unread messages it has returned,
 * as far as the board takes a return of them. A run that starts has settled none.
 *
 * @returns {{ toLookAt: (retired: Retirement[]) => Retirement[], settle: (retirement: Retirement) => void, posted: (to: MemberId) => void }}
 *   `toLookAt`, given every retirement the grants state now, gives those not settled with that successor,
 *   and forgets each member that is no longer retired; `settle` settles one; `posted` says that a message
 *   to `to` was posted, so its retirement, where it has one, is to be looked at again
 */
export function settledRetirements() {
  const successors = new Map();
  return {
    toLookAt: (retired) => {
      const stillRetired = new Set(retired.map(({ member }) => member.toString()));
      for (const member of successors.keys()) if (!stillRetired.has(member)) successors.delete(member);
      return retired.filter(({ member, successor }) => successors.get(member.toString()) !== successor.toString());
    },
    settle: ({ member, successor }) => {
      successors.set(member.toString(), successor.toString());
    },
    posted: (to) => {
      successors.delete(to.toString());
    },
  };
}

/**
 * Returns the unread messages of each member the grants retire and the run has not settled, once a pass
 * and the same on every board, and settles each member once its returns are appended. It asks the store
 * nothing where every retirement is settled.
 *
 * @param {ReturnStore} store
 * @param {object} pass
 * @param {import('../grants.mjs').Grants} pass.grants
 * @param {ReturnType<typeof settledRetirements>} pass.settled held for the run
 * @param {string} pass.now the pass's time, as `newFact` takes it
 * @param {() => Promise<void>} pass.progressed as `ReturnStore` calls it
 * @returns {Promise<number>} how many facts it wrote
 * @throws what the store raised, and what `progressed` throws, the member in hand and those after it left unsettled
 */
export async function returnedToSenders(store, { grants, settled, now, progressed }) {
  const retirements = settled.toLookAt(retiredMembers(grants));
  if (retirements.length === 0) return 0;
  const unread = await store.unreadOf(retirements.map(({ member }) => member), progressed);
  const unreadBy = Map.groupBy(unread, ({ to }) => to.toString());
  let written = 0;
  for (const { member, successor } of retirements) {
    const messages = unreadBy.get(member.toString()) ?? [];
    const facts = returnedFacts({ unread: messages, successor, now });
    written += await store.append(facts.map((fact, index) => ({ fact, message: messages[index] })), progressed);
    settled.settle({ member, successor });
  }
  return written;
}
