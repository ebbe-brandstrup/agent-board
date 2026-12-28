import { harnessEnded } from './harness-end.mjs';
import { armingGrounds } from './own-receiver.mjs';
import { ASKS } from './receiver-asks.mjs';

/**
 * A receiver's waiter on its member's record, as the asks it makes (`receiverWalk`): its arming, the
 * renewals of its lease, and its end.
 */

/** How many times a receiver renews its waiter lease within the lease each renewal writes. */
export const RENEWALS_PER_LEASE = 3;

const NOW = Object.freeze({ ask: ASKS.time });

/**
 * Arms a receiver as its member's by recording what the receiver is on the member's record
 * (`member-events.mjs`). Every event names the receiver as the waiter and its session, and carries
 * the receiver's time as `at`.
 *
 * It arms with one event (`waiter-armed`), in place of the receiver it reads armed just before
 * (`armingGrounds`), or, where it is started at its session's turn end, the one its look at presence
 * found, and only where that look says the session needs it. The event makes the receiver the
 * member's armed receiver, the record's waiter, with a lease of `presence` and the harness process
 * the receiver serves, `harness`, read before arming, so no reader sees the receiver armed and not yet present. The read sees every arming that landed before it, so an arming
 * is left out only where another receiver armed between that read and the write, or where the write
 * is made again after a newer arming; this receiver is then not armed. Which record each later event
 * changes is the record's rules' to decide: a renewal (`renewed`) and a waiter's end (`waiter-ended`)
 * apply only while the record holds this receiver as its waiter, so a receiver a newer arming
 * retired renews and ends nothing, however it ends.
 *
 * @returns {Generator<object, { waiter: object, renewalDue: number } | undefined, unknown>} whose result is the
 *   armed waiter, as `waiterEnded` ends it, and when the next renewal of its lease is due,
 *   `RENEWALS_PER_LEASE` to a lease; undefined where a receiver started at a turn's end is not needed
 */
export function* armedWaiter({ session, receiver, presence, harness, atTurnEnd = false }) {
  const grounds = yield* armingGrounds({ session, atTurnEnd, harness });
  if (grounds === undefined) return undefined;
  return yield* armedInPlaceOf(grounds.replaces, { session, receiver, presence, harness });
}

/** Arms the receiver in place of the one it `replaces`, undefined where none is armed, and gives the armed waiter as `armedWaiter` does. */
export function* armedInPlaceOf(replaces, waiter) {
  return { waiter, renewalDue: yield* leased(waiter, 'waiter-armed', { harness: waiter.harness, replaces }) };
}

/** Records `kind` with a waiter lease of `presence` from now, and says when its renewal is due. */
export function* leased(waiter, kind, fields = {}) {
  const at = yield NOW;
  yield* recorded(waiter, kind, { at, until: at + waiter.presence, ...fields });
  return at + waiter.presence / RENEWALS_PER_LEASE;
}

function* recorded({ session, receiver }, kind, fields) {
  yield { ask: ASKS.record, event: { kind, session, waiter: receiver, ...fields } };
}

/**
 * Records the waiter ended, so it is not attached for the rest of its lease; first, where its
 * session has ended by then, the end of the harness process its arming recorded (`harnessEnded`).
 */
export function* waiterEnded(waiter, harnessEnd) {
  if (yield* harnessEnded(harnessEnd, ASKS)) yield* recorded(waiter, 'harness-ended', { at: yield NOW, harness: waiter.harness });
  yield* recorded(waiter, 'waiter-ended', { at: yield NOW });
}

/** Where recording the end fails too, the error being thrown stays the one the caller learns of; the waiter lapses with its lease. */
export function* waiterEndedQuietly(waiter, harnessEnd) {
  try {
    yield* waiterEnded(waiter, harnessEnd);
  } catch {
    // reported by the error that ended the receiver
  }
}

