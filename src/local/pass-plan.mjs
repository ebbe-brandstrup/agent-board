import { requesters } from '../grants.mjs';
import { faultedDecision, notTakenDecision } from '../forwarder/decisions.mjs';
import { decideRequest, isDecided, namesToDecide, whatToTake } from './forwarder.mjs';
import { isOfTheRecord } from './record-hold.mjs';

/** The kinds of ask a forwarder's pass makes, each answered as `forwardingPass` says. */
export const PASS_ASKS = Object.freeze({ owner: 'owner', list: 'list', take: 'take', progressed: 'progressed', grants: 'grants', decide: 'decide' });

/**
 * The plan of one pass of the local board's forwarder, as the asks it makes of the board folder and
 * the record. It takes the requests of each member the grants define or a fault in them left out
 * (`requesters`), in that order, and gives every request it took to one decision call, whose
 * records carry the time `now`; a pass that takes none makes no decision call. Which requests it
 * takes, and the work that costs, is `requestsTaken`'s. The decision of each request is
 * `decideRequest`'s. One it fails to decide, for a fault of the board's own, is said to `sayFault`
 * and answered as `faultedDecision` says, and one whose decision the record does not take is said
 * and answered as `notTakenDecision` says, so neither holds up a request beside it.
 *
 * `grants` and `userIds` say only where it looks and what it leaves waiting. A decision may be a refusal,
 * which is final, and a request may have been written since they were read, after the grants tables came to
 * allow it. So the grants are read again once every request is taken, and those alone judge them. They judge only
 * the requests of the members a pass that began with them would look for (`requesters`); another's waits for such a pass.
 *
 * @param {{ grants: import('../grants.mjs').Grants, userIds: Map<string, number>,
 *   record: import('../forwarder/decisions.mjs').RecordLookUp, now: string, sayFault: import('../forwarder/faults-said.mjs').SayFault }} input
 *   `record`, the record the requests are taken against, looked up as the pass goes
 * @returns {Generator<object, { taken: number, decisions: object[] }, unknown>} whose result is how
 *   many requests it took and the decisions the decision call gave. Its asks, besides
 *   `requestsTaken`'s:
 *   - `{ ask: PASS_ASKS.grants }`: `{ grants, userIds }` as the tables give them now, asked where it took a request.
 *   - `{ ask: PASS_ASKS.decide, choices, instead }`: the decisions of `choices`, each a function from the record a
 *     decision is made in to that request's decision, all made in one transaction, with the decision
 *     `instead(index, fault)` gives written in place of one the record does not take (`decideAll`).
 */
export function* forwardingPass({ grants, userIds, record, now, sayFault }) {
  const entries = yield* requestsTaken({ grants, userIds, record, sayFault });
  if (entries.length === 0) return { taken: 0, decisions: [] };
  const judgedBy = yield { ask: PASS_ASKS.grants };
  const judged = new Set(requesters(judgedBy.grants).map(String));
  const choiceOf = (entry) => (held) => pastFaults(() => (judged.has(entry.owner.toString()) ? decideRequest({ record: held, ...judgedBy, entry, now }) : { outcome: 'deferred' }), { owner: entry.owner, sayFault, otherwise: (fault) => faultedDecision(entry, fault) });
  const failedInstead = (index, fault) => {
    sayFault(`a request of ${entries[index].owner}`, fault);
    return notTakenDecision(entries[index]);
  };
  const decisions = yield { ask: PASS_ASKS.decide, choices: entries.map(choiceOf), instead: failedInstead };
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
 * whatever the outbox holds. A request it fails to judge, for a fault of the board's own, is taken with
 * its text, for its decision to answer.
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
 *   record: import('../forwarder/decisions.mjs').RecordLookUp, sayFault: import('../forwarder/faults-said.mjs').SayFault }} input
 * @returns {Generator<object, object[], unknown>} whose result is the requests taken, in order, each
 *   `{ owner, uid, name }` with its file's content
 */
export function* requestsTaken({ grants, userIds, record, sayFault }) {
  const taken = [];
  for (const owner of requesters(grants)) {
    taken.push(...(yield* requestsOfMember({ grants, userIds, record, sayFault, owner })));
    yield { ask: PASS_ASKS.progressed };
  }
  return taken;
}

function* requestsOfMember({ grants, userIds, record, sayFault, owner }) {
  const uid = yield { ask: PASS_ASKS.owner, owner };
  if (uid === undefined) return [];
  const { names } = yield { ask: PASS_ASKS.list, owner };
  const taken = [];
  for (const name of namesToDecide({ grants, userIds, owner, uid, names })) {
    const take = pastFaults(() => (isDecided(record, { owner, name }) ? 'nothing' : whatToTake({ record, grants, userIds, entry: { owner, uid, name } })), { owner, sayFault, otherwise: () => 'text' });
    if (take === 'nothing') continue;
    const content = yield { ask: PASS_ASKS.take, entry: { owner, uid, name }, body: take === 'text' };
    if (content !== undefined) taken.push({ owner, uid, name, ...content });
  }
  return taken;
}

/** What `work` on one request gives, or, where it meets a fault that is not the record's, that fault said and what `otherwise` gives. */
function pastFaults(work, { owner, sayFault, otherwise }) {
  try {
    return work();
  } catch (error) {
    if (isOfTheRecord(error)) throw error;
    sayFault(`a request of ${owner}`, error);
    return otherwise(error);
  }
}
