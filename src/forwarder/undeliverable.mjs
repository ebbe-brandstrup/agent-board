import { stateOf } from '../member-state.mjs';
import { outcomeOf } from '../outcomes.mjs';
import { newFact } from '../records.mjs';
import { msOfTime, timeText } from '../time-forms.mjs';
import { handedAt as handOversOf } from '../wake-record.mjs';

/**
 * When the forwarder writes a message's undeliverable fact: the board's rule that no message ends in
 * silence, decided from values the forwarder observed, the same on every board.
 *
 * A message is **out of reach** while no live session of its recipient can be handed it: no waiter
 * is attached, or the run the attached waiter serves, as its harness process holds it, was handed the
 * message already and has not read it, as a session that dropped a hand-over has, or nothing can be handed to the member at all,
 * because the grants do not define it or its wake record, which every hand-over is committed to,
 * cannot be read. A turn in progress holds the fact back, since it reads what reached it. Nothing
 * else does: a lapsed turn claim, or none ever written, leaves the decision to the baseline.
 *
 * @typedef {{ id: string | import('../ids.mjs').BoardId, at: string, facts: Record<string, unknown> }} AwaitedMessage a message the
 *   forwarder looks at: its id, when it was delivered, and the facts held of it, by kind
 * @typedef {{ state: 'working' | 'listening' | 'deaf' | 'offline', since?: string, waiterAttached: boolean }} ReadState
 *   the member's state as `stateOf` reads it
 */

/**
 * Whether the message gets its undeliverable fact now, and what it records.
 *
 * It does where the message has no outcome yet (`outcomeOf`: neither a read, a return
 * nor an undeliverable fact), it is out of reach, its member is not `working`, and `now` is at least `bound` past the last
 * moment it was in reach or held back: the latest of its delivery, the state's since, and its
 * hand-over to the run the waiter serves.
 *
 * @param {object} input
 * @param {AwaitedMessage} input.message
 * @param {number | undefined} input.handedAt the moment of the message's first hand-over to the run
 *   the member's waiter serves, in milliseconds since the epoch; undefined where that run was not
 *   handed it
 * @param {boolean} input.handable whether the member can be handed anything at all: the grants define
 *   it and its wake record can be read
 * @param {ReadState} input.state
 * @param {number} input.now milliseconds since the epoch
 * @param {number} input.bound milliseconds, the board's `undeliverable` lease
 * @returns {{ state: string, since?: string } | undefined} the state and since the fact records,
 *   `since` absent where the state's is unknown; undefined where no fact is written now
 */
export function undeliverableNow({ message, handedAt, handable, state, now, bound }) {
  if (outcomeOf(message.facts) !== undefined) return undefined;
  if (!isOutOfReach({ handable, waiterAttached: state.waiterAttached, handed: handedAt !== undefined })) return undefined;
  if (state.state === 'working') return undefined;
  if (!isPastBound(lastInReach({ message, handedAt, state }), now, bound)) return undefined;
  return state.since === undefined ? { state: state.state } : { state: state.state, since: state.since };
}

/**
 * `undeliverableNow` of a message, from what the forwarder observed of its recipient: the member's
 * record, whether its harness process lives, its wake record, and whether the grants define it.
 *
 * @param {object} input
 * @param {AwaitedMessage} input.message
 * @param {import('../member-record.mjs').MemberRecord | undefined} input.record the member's record,
 *   undefined where it has none, or none that can be read
 * @param {'alive' | 'gone' | 'unknown'} input.harnessLives as a check of the record's harness process answers
 * @param {{ record: import('../wake-record.mjs').WakeRecord } | { unreadable: string }} input.wakes
 *   the member's wake record, or why it could not be read
 * @param {boolean} input.granted whether the grants define the member
 * @param {number} input.now milliseconds since the epoch
 * @param {number} input.bound milliseconds
 * @returns {{ state: string, since?: string } | undefined} as `undeliverableNow`
 */
export function undeliverableGiven({ message, record, harnessLives, wakes, granted, now, bound }) {
  const state = stateOf(record, { now, harnessLives });
  const handable = granted && 'record' in wakes;
  return undeliverableNow({ message, handedAt: handedToWaitersRun(message, record, wakes), handable, state, now, bound });
}

/**
 * The undeliverable facts one pass writes: one for each message `undeliverableGiven` decides gets it
 * now, by the member it could not be delivered to, at the pass's time.
 *
 * @param {object} input
 * @param {(AwaitedMessage & { id: import('../ids.mjs').BoardId, to: import('../member-id.mjs').MemberId })[]} input.messages
 *   the messages without an outcome the pass found, each with its recipient
 * @param {(member: import('../member-id.mjs').MemberId) => { record: object | undefined, harnessLives: string, wakes: object, granted: boolean }} input.observedOf
 *   what the pass observed of a recipient, as `undeliverableGiven` takes it
 * @param {number} input.now milliseconds since the epoch, the pass's time
 * @param {number} input.bound milliseconds
 * @returns {import('../records.mjs').Fact[]}
 */
export function undeliverableFacts({ messages, observedOf, now, bound }) {
  return messages.flatMap((message) => {
    const decided = undeliverableGiven({ message, ...observedOf(message.to), now, bound });
    return decided === undefined ? [] : [newFact({ fact: 'undeliverable', about: message.id, by: message.to, at: timeText(now), ...decided })];
  });
}

/**
 * Whether a message delivered at `at` may be due its fact at `now`: no message is before the bound
 * has passed since its delivery, as the bound counts from the latest of moments its delivery is one
 * of. A forwarder looks no closer at a message that may not be due yet.
 *
 * @param {string} at the message's delivery
 * @param {number} now milliseconds since the epoch
 * @param {number} bound milliseconds
 * @returns {boolean}
 */
export function mayBeDue(at, now, bound) {
  return isPastBound(msOfTime(at), now, bound);
}

function isPastBound(moment, now, bound) {
  return now >= moment + bound;
}

function isOutOfReach({ handable, waiterAttached, handed }) {
  return !handable || !waiterAttached || handed;
}

/** The first hand-over of the message to the run the waiter serves, its session's as its harness process holds it, where the wake record holds one. */
function handedToWaitersRun(message, record, wakes) {
  if (record === undefined || !('record' in wakes)) return undefined;
  return handOversOf(wakes.record, record.session, record.harness).get(message.id.toString());
}

function lastInReach({ message, handedAt, state }) {
  const moments = [msOfTime(message.at), state.since === undefined ? undefined : msOfTime(state.since), handedAt];
  return Math.max(...moments.filter((moment) => moment !== undefined));
}

/**
 * The key a forwarder's run follows a message by: its id's text. Every place that keeps or looks up a
 * followed message goes through it, so a run that drops a settled message finds the one it follows.
 *
 * @param {{ id: unknown }} message
 * @returns {string}
 */
export function followedKey({ id }) {
  return id.toString();
}

/**
 * The messages a forwarder's run still follows once it has read the outcome facts of some of them:
 * every one it followed but those whose facts, as read, hold an outcome (`outcomeOf`). A run drops
 * each message once it has its outcome, so what a pass reads stays bounded by the messages that may
 * still need one rather than growing with the board's history.
 *
 * @param {Map<string, { id: unknown }>} followed the messages followed, by `followedKey`
 * @param {{ id: unknown, facts: Record<string, unknown> }[]} read messages whose outcome facts were read
 * @returns {Map<string, { id: unknown }>} a new map; `followed` is left as it was
 */
export function stillFollowed(followed, read) {
  const settled = new Set(read.filter(({ facts }) => outcomeOf(facts) !== undefined).map(followedKey));
  return new Map([...followed].filter(([key]) => !settled.has(key)));
}
