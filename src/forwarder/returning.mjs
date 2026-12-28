import { retiredMembers } from '../grants.mjs';
import { newFact } from '../records.mjs';
import { answeredWalk } from '../walk.mjs';

/**
 * @typedef {import('../ids.mjs').BoardId} BoardId
 * @typedef {import('../member-id.mjs').MemberId} MemberId
 * @typedef {{ member: MemberId, successor: MemberId }} Retirement
 * @typedef {{ id: BoardId, to: MemberId }} UnreadMessage a message by its id and recipient, with whatever
 *   else its board's store keeps of it
 * @typedef {{ fact: import('../records.mjs').Fact, message: UnreadMessage }} Return a message and its
 *   returned fact
 * @typedef {object} ReturnStore what a board answers of its members' unread messages, and where it appends
 *   their returned facts
 * @property {(members: MemberId[], progressed: () => Promise<void>, most?: number) => Promise<UnreadMessage[]>} unreadOf
 *   the messages to `members` that are unread (`isUnread`), without their text, calling `progressed` after
 *   each ask of the board that the messages' number makes grow: every one of them where there are fewer than
 *   `most`, or where that is not given, and otherwise the oldest `most`. A board may also
 *   give a message that is no longer unread but that it still lists, and `append` writes nothing more of it
 * @property {(decided: Return[], progressed: () => Promise<void>) => Promise<number>} append
 *   appends each fact at the board's commit boundary only where neither a read nor a return of its message
 *   is held there, and leaves no message whose fact it wrote, or whose read or return is held, among its
 *   member's unread ones. It calls `progressed` as it goes, however many facts there are, and answers how
 *   many it wrote. A fact the board cannot take is said, and its message stays unread
 */

/**
 * The retirements a forwarder's run has settled: those whose member's unread messages it has returned,
 * as far as the board takes a return of them. A run that starts has settled none.
 *
 * @returns {{ toLookAt: (retired: Retirement[]) => Retirement[], settle: (retirement: Retirement) => void,
 *   posted: (to: MemberId) => void, forgetAllBut: (retired: Retirement[]) => void,
 *   leavePartWay: (retired: Retirement[]) => void, isPartWay: (to: MemberId) => boolean }}
 *   `toLookAt` gives those of `retired` not settled with that successor, and changes nothing; `settle`
 *   settles one; `posted` says that a message to `to` was posted, so its retirement, where it has one, is
 *   to be looked at again; and `forgetAllBut`, given every retirement the grants state now, forgets each
 *   member that is no longer retired, so one retired again is looked at again, and each left part-way.
 *   `leavePartWay` says that a pass returned some of the messages to these members and may have left
 *   others to the next, which `isPartWay` then answers of a member, so nothing else is decided of those meanwhile
 */
export function settledRetirements() {
  const successors = new Map();
  let partWay = new Set();
  return {
    toLookAt: (retired) => retired.filter(({ member, successor }) => successors.get(member.toString()) !== successor.toString()),
    settle: ({ member, successor }) => {
      successors.set(member.toString(), successor.toString());
    },
    posted: (to) => {
      successors.delete(to.toString());
    },
    forgetAllBut: (retired) => {
      partWay = new Set();
      const stillRetired = new Set(retired.map(({ member }) => member.toString()));
      for (const member of successors.keys()) if (!stillRetired.has(member)) successors.delete(member);
    },
    leavePartWay: (retired) => {
      partWay = new Set(retired.map(({ member }) => member.toString()));
    },
    isPartWay: (to) => partWay.has(to.toString()),
  };
}

/** The kinds of ask a pass over the retired members makes, each answered as `returningPass` says. */
export const RETURN_ASKS = Object.freeze({ unread: 'unread', grants: 'grants', append: 'append' });

/**
 * One pass over the retired members, as the asks it makes of the board: it returns the unread messages
 * of each member the grants retire and the run has not settled, and settles those members once the
 * returns are appended. It asks nothing where every retirement is settled.
 *
 * `grants` say only whose messages it looks for. A return is final, and a message may have been posted
 * since those were read, to a member no longer retired by then. So the grants are read again once the
 * messages are found, and each is returned as those say: to the successor they name, and not at all
 * where they do not retire its member.
 *
 * With `most` it returns no more messages than that, so its length does not grow with a mailbox, and
 * settles those members only where it was given fewer; otherwise it leaves them part-way, and the next pass
 * goes on from what is then unread. So only a board whose `append` leaves none of what it is given among the
 * unread ones, or fails, is given a bound: another's pass could meet the same messages for good.
 *
 * @param {object} pass
 * @param {import('../grants.mjs').Grants} pass.grants
 * @param {ReturnType<typeof settledRetirements>} pass.settled held for the run
 * @param {string} pass.now the pass's time, as `newFact` takes it
 * @param {number} [pass.most] the most messages it returns, however many are unread where not given
 * @returns {Generator<object, number, unknown>} whose result is how many facts were written. Its asks:
 *   - `{ ask: RETURN_ASKS.unread, members, most }`: the messages to `members`, as `ReturnStore`'s `unreadOf`
 *     gives them
 *   - `{ ask: RETURN_ASKS.grants }`: the grants as the tables give them now, asked where a message is unread
 *   - `{ ask: RETURN_ASKS.append, decided }`: appends `decided` as `ReturnStore`'s `append` does, and
 *     answers how many facts it wrote
 *   An ask that fails ends the pass with that error, no member settled or part-way.
 */
export function* returningPass({ grants, settled, now, most = Infinity }) {
  const retired = retiredMembers(grants);
  settled.forgetAllBut(retired);
  const unsettled = settled.toLookAt(retired);
  if (unsettled.length === 0) return 0;
  const unread = yield { ask: RETURN_ASKS.unread, members: unsettled.map(({ member }) => member), most };
  const stillRetired = unread.length === 0 ? unsettled : retirementsAmong(unsettled, yield { ask: RETURN_ASKS.grants });
  const written = yield { ask: RETURN_ASKS.append, decided: returnsOf(unread, { retired: stillRetired, now }) };
  if (unread.length < most) stillRetired.forEach(settled.settle);
  else settled.leavePartWay(stillRetired);
  return written;
}

/** The retirements `grants` state of the members `lookedFor` names, each with the successor `grants` give it. */
function retirementsAmong(lookedFor, grants) {
  const members = new Set(lookedFor.map(({ member }) => member.toString()));
  return retiredMembers(grants).filter(({ member }) => members.has(member.toString()));
}

/**
 * The return of each unread message to a member among `retired`, by its recipient and naming that
 * recipient's successor.
 *
 * @returns {Return[]} in the order of `unread`
 */
function returnsOf(unread, { retired, now }) {
  const successors = new Map(retired.map(({ member, successor }) => [member.toString(), successor]));
  return unread.filter(({ to }) => successors.has(to.toString())).map((message) => {
    const { id, to } = message;
    return { fact: newFact({ fact: 'returned', about: id, by: to, at: now, successor: successors.get(to.toString()) }), message };
  });
}

/**
 * Makes one `returningPass`, once a forwarder's pass and the same on every board, its asks answered by
 * the board's store.
 *
 * @param {ReturnStore} store
 * @param {object} pass `grants`, `settled`, `now` and `most` as `returningPass` takes them
 * @param {import('../grants.mjs').Grants} pass.grants
 * @param {() => Promise<import('../grants.mjs').Grants>} pass.grantsNow reads the grants tables
 * @param {ReturnType<typeof settledRetirements>} pass.settled
 * @param {string} pass.now
 * @param {number} [pass.most]
 * @param {() => Promise<void>} pass.progressed as `ReturnStore` calls it
 * @returns {Promise<number>} how many facts it wrote
 * @throws what the store raised, and what `progressed` throws, no member settled by this pass
 */
export function returnedToSenders(store, { grants, grantsNow, settled, now, most, progressed }) {
  return answeredWalk(returningPass({ grants, settled, now, most }), {
    [RETURN_ASKS.unread]: ({ members, most: bound }) => store.unreadOf(members, progressed, bound),
    [RETURN_ASKS.grants]: () => grantsNow(),
    [RETURN_ASKS.append]: ({ decided }) => store.append(decided, progressed),
  }, 'a pass over the retired members');
}
