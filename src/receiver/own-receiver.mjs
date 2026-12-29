import { isSameProcess } from '../process-identity.mjs';
import { ASKS } from './receiver-asks.mjs';

/**
 * Whether a session needs a receiver of its own to stay reachable: where the member has no record;
 * where its record is about this session and no receiver is attached; and where its record is about
 * another session and the member is not present, or present for a session of this same harness process.
 *
 * A session's own record is judged by its receiver, since a session in a turn is present
 * even with no receiver attached, and nothing would then reach it once the turn is over.
 *
 * Another session's is judged by presence, so nothing is taken from a session of another harness
 * process that is in a turn. A harness process that starts a new session in place of its old one, as a
 * fork or a clear does, leaves the old session's receiver attached, waking a session nobody watches, so
 * the new session needs its own. A member present for a session of another harness process, or of a
 * process this one cannot tell from its own, is that session's, misconfigured with the same member,
 * which this one does not take over: two sessions taking one receiver from each other would each wake
 * the other in turn.
 *
 * @param {{ present: boolean, receiverAttached: boolean, session?: string, harness?: import('../process-identity.mjs').HarnessProcess }} presence
 *   whether the member is present and a receiver attached, and the session and harness process its
 *   record names, as the board's `ownPresence` reads them from the member's own record
 * @param {{ session: string, harness?: import('../process-identity.mjs').HarnessProcess }} here the
 *   session, and the harness process it runs in, undefined where it cannot be read
 * @returns {boolean}
 */
export function needsItsOwnReceiver({ present, receiverAttached, session, harness }, here) {
  if (session === here.session) return !receiverAttached;
  return !present || isSameProcess(harness, here.harness);
}

/**
 * What a receiver's arming rests on, as the asks it makes (`receiverWalk`): the receiver it arms in
 * place of, given the harness process its session runs in. One started for its session's turn end arms
 * only where the session needs a receiver of its own (`needsItsOwnReceiver`), and in place of the
 * receiver the same look at the member's presence found, so a receiver armed after that look stays
 * armed and the record refuses this arming; any other receiver arms in place of the one armed now.
 *
 * @param {{ session: import('../session-id.mjs').SessionId, atTurnEnd: boolean, harness?: object }} input
 *   `harness` is the harness process the session runs in, undefined where it cannot be read
 * @returns {Generator<object, { replaces?: object } | undefined, unknown>} the receiver it arms in place of; undefined
 *   where a receiver started at a turn's end is not needed
 */
export function* armingGrounds({ session, atTurnEnd, harness }) {
  if (!atTurnEnd) return { replaces: yield { ask: ASKS.armed } };
  const presence = yield { ask: ASKS.presence };
  if (!needsItsOwnReceiver(presence, { session: session.toString(), harness })) return undefined;
  return { replaces: presence.receiver };
}
