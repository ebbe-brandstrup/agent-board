import { requesters } from '../grants.mjs';
import { decideRequest, isDecided, namesToDecide, whatToTake } from './forwarder.mjs';

/** The kinds of ask a forwarder's pass makes, each answered as `forwardingPass` says. */
export const PASS_ASKS = Object.freeze({ owner: 'owner', list: 'list', take: 'take', progressed: 'progressed', decide: 'decide' });

/**
 * The plan of one pass of the local board's forwarder, as the asks it makes of the board folder and
 * the record. It takes the requests of each member the grants define or a fault in them left out
 * (`requesters`), in that order, and gives every request it took to one decision call, whose
 * records carry the time `now`; a pass that takes none makes no decision call. Which requests it
 * takes, and the work that costs, is `requestsTaken`'s. The decision of each request is
 * `decideRequest`'s.
 *
 * @param {{ grants: import('../grants.mjs').Grants, userIds: Map<string, number>,
 *   record: import('../forwarder/decisions.mjs').RecordLookUp, now: string }} input `record`, the
 *   record the requests are taken against, looked up as the pass goes
 * @returns {Generator<object, { taken: number, decisions: object[] }, unknown>} whose result is how
 *   many requests it took and the decisions the decision call gave. Its asks, besides
 *   `requestsTaken`'s:
 *   - `{ ask: PASS_ASKS.decide, choices }`: the decisions of `choices`, each a function from the record a
 *     decision is made in to that request's decision, all made in one transaction.
 */
export function* forwardingPass({ grants, userIds, record, now }) {
  const entries = yield* requestsTaken({ grants, userIds, record });
  if (entries.length === 0) return { taken: 0, decisions: [] };
  const decisions = yield { ask: PASS_ASKS.decide, choices: entries.map((entry) => (held) => decideRequest({ record: held, grants, userIds, entry, now })) };
  return { taken: entries.length, decisions };
}

/**
 * The requests a pass takes for a decision, member by member, without deciding them, as a
 * forwarder's last look before it ends idle takes them too. From each member it takes the requests
 * in its outbox, oldest first by their names, whose outcome the record does not hold and that would
 * not only wait (`namesToDecide`, `whatToTake`), each file taken as far as its decision needs. It
 * passes over a member whose outbox has no owner it can see, without listing it; a file it cannot
 * take is left out. It looks up only the names the listing gives, which `readOutbox` bounds by what
 * the forwarder serves of an outbox, so the record lookups of a member's outbox are bounded
 * whatever the outbox holds.
 *
 * Each yielded ask is answered by the value passed back to `next`:
 * - `{ ask: PASS_ASKS.owner, owner }`: the user id that owns the member's outbox, or undefined where it
 *   is not there or cannot be looked at.
 * - `{ ask: PASS_ASKS.list, owner }`: the member's outbox as `readOutbox` reads it, `{ names }`, with no
 *   names for one holding more than the forwarder serves.
 * - `{ ask: PASS_ASKS.take, entry: { owner, uid, name }, body }`: the request's file taken, `{ text }`
 *   where `body` asks for its text and `{}` otherwise, or `{ unreadable }`; undefined where it
 *   cannot be taken.
 * - `{ ask: PASS_ASKS.progressed }`: nothing, once the work of a member's outbox has been reported.
 *
 * @param {{ grants: import('../grants.mjs').Grants, userIds: Map<string, number>,
 *   record: import('../forwarder/decisions.mjs').RecordLookUp }} input
 * @returns {Generator<object, object[], unknown>} whose result is the requests taken, in order, each
 *   `{ owner, uid, name }` with its file's content
 */
export function* requestsTaken({ grants, userIds, record }) {
  const taken = [];
  for (const owner of requesters(grants)) {
    taken.push(...(yield* requestsOfMember({ grants, userIds, record, owner })));
    yield { ask: PASS_ASKS.progressed };
  }
  return taken;
}

function* requestsOfMember({ grants, userIds, record, owner }) {
  const uid = yield { ask: PASS_ASKS.owner, owner };
  if (uid === undefined) return [];
  const { names } = yield { ask: PASS_ASKS.list, owner };
  const taken = [];
  for (const name of namesToDecide({ grants, userIds, owner, uid, names })) {
    if (isDecided(record, { owner, name })) continue;
    const take = whatToTake({ record, grants, userIds, entry: { owner, uid, name } });
    if (take === 'nothing') continue;
    const content = yield { ask: PASS_ASKS.take, entry: { owner, uid, name }, body: take === 'text' };
    if (content !== undefined) taken.push({ owner, uid, name, ...content });
  }
  return taken;
}
