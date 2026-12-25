import { whereToWriteInstead } from './retirement.mjs';

/**
 * What becomes of a message in the end: the kinds of fact that are an outcome, which of them wins,
 * and what each means for the message's sender. What a fact holds is in `records.mjs`.
 *
 * @typedef {import('./member-id.mjs').MemberId} MemberId
 * @typedef {'read' | 'returned' | 'undeliverable'} OutcomeKind
 */

/**
 * The one outcome a message's recipient records; the forwarder decides every other. It is a single
 * kind because a NATS write can be made to depend on one subject being empty, so that is the one a
 * forwarder's outcome is written against (`nats/undeliverable.mjs`).
 */
export const RECIPIENTS_OUTCOME = 'read';

/** Each outcome, the one that wins first, with whether it takes the message off its recipient's unread messages. */
const OUTCOMES = Object.freeze({
  [RECIPIENTS_OUTCOME]: { endsUnread: true },
  returned: { endsUnread: true },
  undeliverable: { endsUnread: false },
});

/** The kinds of fact that are a post's outcome, the one that wins first. */
export const OUTCOME_KINDS = Object.freeze(Object.keys(OUTCOMES));

/** The kinds of fact any one of which leaves its message no longer unread. */
export const KINDS_ENDING_UNREAD = Object.freeze(OUTCOME_KINDS.filter((kind) => OUTCOMES[kind].endsUnread));

/**
 * A post's outcome, from the facts held of it by kind, of which only the kinds are looked at: the
 * first of `OUTCOME_KINDS` held, and otherwise none yet.
 *
 * @param {Record<string, unknown>} facts
 * @returns {OutcomeKind | undefined}
 */
export function outcomeOf(facts) {
  return OUTCOME_KINDS.find((kind) => kind in facts);
}

/**
 * @param {Record<string, unknown>} facts the facts held of a message by kind, as `outcomeOf` takes them
 * @returns {boolean} whether the message is unread for its recipient, as an undeliverable one is
 */
export function isUnread(facts) {
  return !KINDS_ENDING_UNREAD.some((kind) => kind in facts);
}

/**
 * Whether an outcome may be recorded of a message: neither it nor one that wins over it is held.
 *
 * @param {OutcomeKind} kind
 * @param {Record<string, unknown>} facts the facts held of the message by kind, as `outcomeOf` takes them
 * @returns {boolean}
 * @throws {RangeError} for a kind that is no outcome
 */
export function mayRecordOutcome(kind, facts) {
  if (!OUTCOME_KINDS.includes(kind)) throw new RangeError(`${kind} is not one of the outcome kinds, ${OUTCOME_KINDS.join(', ')}`);
  const held = outcomeOf(facts);
  return held === undefined || OUTCOME_KINDS.indexOf(kind) < OUTCOME_KINDS.indexOf(held);
}

/**
 * What a returned fact means and what its sender does about it. It does not say that nobody saw the
 * message, since a member that takes its messages with `listen` may have done what one asked and
 * marked none read.
 *
 * @param {MemberId} member the message's recipient, retired
 * @param {MemberId} successor
 * @returns {string}
 */
export function meaningOfReturned(member, successor) {
  return `${member} was retired while the board held no read of this message, though one that only listens may have handled it, so ask before giving the work out again; ${whereToWriteInstead(member, successor)}; the text stays on the board, and \`board show\` gives it; a session already handed it may still read it, and a read recorded later means it was read after all.`;
}

/**
 * What an undeliverable fact means, in one sentence naming the state its member was in, for a sender
 * that learns of it from an answer: no session of the member was in reach to read the message for the
 * board's bound, whether none was there to be handed it, the one handed it did not read it, or the
 * member may no longer read it; it stays on the board unread, a session it was handed may still hold
 * it to read later, as one whose user took back the turn it came in does, and it reaches the
 * member's next session that may read it unsent; a plain post again is a second message, and one with the same `--id` is the
 * same message; and a later read means it was read after all.
 *
 * @param {'working' | 'listening' | 'deaf' | 'offline'} state
 * @returns {string}
 */
export function meaningOfUndeliverable(state) {
  return `No session of the member was in reach to read this message for the board's bound while the member was ${state}: it stays on the board unread, a session it was handed may still hold it and read it later, and it reaches the member's next session or run that may read it, without being sent again; posting it again makes a second message the member will read as well, while posting it with the same --id is the same message and changes nothing; and a read recorded later means it was read after all.`;
}
