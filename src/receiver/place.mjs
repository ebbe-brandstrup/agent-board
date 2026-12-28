import { isSameProcess } from '../process-identity.mjs';
import { SessionId } from '../session-id.mjs';
import { ASKS } from './receiver-asks.mjs';

/**
 * Which receiver serves the member where one harness process holds several conversations, each with a receiver of its own,
 * as agy does after `/new`, `/fork` and `/btw`.
 *
 * Of the conversations whose receivers run, the one last prompted serves. A receiver that does not serve stands by: it
 * hands nothing over and does not end, since agy begins a turn in a conversation whose background command ends, and since
 * agy runs no hook as a conversation is dismissed or deleted, which leaves a running receiver alone to see it.
 *
 * As the one that serves leaves, each receiver standing by gives way for one look to every conversation prompted after its own
 * that is there still, as nothing on the board says which of those has a receiver. So the one prompted last of those that have
 * takes the place, whichever looks first.
 *
 * Two conversations of which neither was recorded as prompted, as where no hook of the board's runs, have no order: the one
 * that serves goes on until it has left.
 */

/**
 * What a receiver that does not serve its member does next. A receiver of the same conversation armed later, or of another
 * process, displaces this one for good.
 *
 * @param {object} input
 * @param {{ receiver?: import('../ids.mjs').BoardId, session?: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.serving
 *   what the member's record holds, as the board's `ownPresence` reads it
 * @param {{ session: string, harness: import('../process-identity.mjs').HarnessProcess }} input.own this receiver's
 *   conversation and the process that holds it
 * @param {readonly string[]} [input.prompted] the conversations of that process in the order they were last prompted
 * @param {boolean} [input.isNext] whether the conversation that serves has left (`hasLeft`) and this one has given way to
 *   those prompted after it
 * @param {boolean} input.starting whether this is the receiver's first look, made before it ever armed
 * @returns {'takes' | 'stands-by' | 'newer-receiver' | 'not-armed'} `takes` where it is to arm in place of
 *   the receiver that `serving` names; the last two where it is to end
 */
export function placeOf({ serving, own, prompted = [], isNext = false, starting }) {
  if (isAnotherConversation(serving, own)) return isNext || prompted.indexOf(own.session) > prompted.indexOf(serving.session) ? 'takes' : 'stands-by';
  if (starting) return 'takes';
  return serving.receiver === undefined ? 'not-armed' : 'newer-receiver';
}

/** Whether `serving` is of another conversation than `own`, held by the same harness process. */
export function isAnotherConversation(serving, own) {
  return serving.session !== undefined && serving.session !== own.session && isSameProcess(serving.harness, own.harness);
}

/**
 * Looks at the receiver's place, `placeOf`, as asks (`receiverWalk`).
 *
 * @param {{ own: object, leases: { presence: number, turn: number }, starting: boolean, seenLeft: number }} input `own` and
 *   `starting` as `placeOf` takes them, and at how many looks before this one, each following the other, the conversation that
 *   serves had left
 * @returns {Generator<object, { place: string, serving: object, left: boolean }, unknown>} the place, what the member's
 *   record holds, and whether the conversation it is about has left
 */
export function* placeNow({ own, leases, starting, seenLeft }) {
  const serving = yield { ask: ASKS.presence };
  if (!isAnotherConversation(serving, own)) return { serving, left: false, place: placeOf({ serving, own, starting }) };
  const { prompted } = yield { ask: ASKS.conversations, holder: own.harness };
  const left = yield* hasLeft(serving, leases);
  const isNext = left && seenLeft >= (yield* promptedAfter(own, serving, prompted));
  return { serving, left, place: placeOf({ serving, own, prompted, isNext, starting }) };
}

/** How many conversations were prompted after `own`, the one that serves aside, and are there still. */
function* promptedAfter(own, serving, prompted) {
  let there = 0;
  for (const session of prompted.slice(prompted.indexOf(own.session) + 1)) {
    if (session !== serving.session && (yield { ask: ASKS.says, session, ofItsTurn: false }) !== 'gone') there += 1;
  }
  return there;
}

/**
 * Whether another conversation of the receiver's harness process has left, so its place and the messages it was handed go to
 * one that has not: it is gone; or nothing of it has waited for a message for longer than a lease, and no turn runs in it.
 * The lease is a presence lease where the harness says that no turn runs, as a turn is about to begin where a receiver has
 * just ended, and a turn's where the harness says nothing of it.
 *
 * @param {{ session: string, servedUntil?: number }} conversation until when a receiver of it served, in milliseconds since
 *   the epoch, past now while one does; undefined where none is known to have
 * @param {{ presence: number, turn: number }} leases the board's
 * @returns {Generator<object, boolean, unknown>}
 */
export function* hasLeft({ session, servedUntil = -Infinity }, { presence, turn }) {
  const unservedFor = (yield { ask: ASKS.time }) - servedUntil;
  const said = yield { ask: ASKS.says, session, ofItsTurn: unservedFor >= presence };
  if (said === 'gone') return true;
  return said !== 'running' && unservedFor >= (said === 'idle' ? presence : turn);
}

/**
 * Takes back what each other conversation of the receiver's harness process was handed and can no longer read, as it has
 * left (`hasLeft`), so the member's receiver hands it over again.
 */
export function* takenBack({ session, harness, leases }) {
  const { holding } = yield { ask: ASKS.conversations, holder: harness };
  for (const { session: other, since } of holding) {
    if (other === session.toString() || !(yield* hasLeft({ session: other, servedUntil: since }, leases))) continue;
    yield { ask: ASKS.startRun, session: SessionId.parse(other), holder: harness, keptForItsHolder: false };
  }
}
