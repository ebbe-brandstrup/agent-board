import { NOT_ASKED } from './read-step.mjs';
import { GIVEN_UP } from './step-wait.mjs';

/**
 * What a session's user is told of a step a hook ran that left something undone: one sentence,
 * whatever came of it, saying what it means and what to do. A read comes first, then the turn's
 * event; a cause both share is said once. A turn event within a turn tells nothing, as the turn's
 * next event records the turn all the same and its end tells why where it cannot, so a board out of
 * reach is told at a turn's start and end and not at every tool call.
 */

/**
 * The sentence a step tells, from what it came to.
 *
 * @param {{ readFailed?: string, keepFailed?: string, kept?: string[], refusal?: { code: string, message: string }, turnFailed?: string }} outcome
 *   as `readStepOutcome` gives it, or a turn event's `{ turnFailed }` alone
 * @param {'turn-started' | 'in-turn' | 'turn-ended' | 'harness-ended' | undefined} event what the hook's event means for the turn
 * @returns {string | undefined} undefined where the step left nothing its user must hear of
 */
export function stepTells(outcome, event) {
  const read = whyNotRead(outcome);
  const turn = outcome.turnFailed === undefined ? undefined : TURN_EVENTS[event];
  if (turn === undefined) return read;
  if (read === undefined) return `${turn.subject} was not recorded, as ${outcome.turnFailed}; ${turn.means}`;
  if (sharesCause(outcome)) return `${read}; for the same reason, ${turn.subject} was not recorded; ${turn.means}`;
  return `${read}; and ${turn.subject} was not recorded, as ${outcome.turnFailed}; ${turn.means}`;
}

/**
 * The sentence of a read step that left a read of theirs unwritten, however many it left. A read
 * shown that could not be kept is lost, whatever else is kept, so that is said first; a refusal of
 * the board's names what to put right; a read kept on this machine is asked for again by itself. A
 * read the board queued is no failure, so tells nothing, and nor does a step that wrote every read.
 */
function whyNotRead({ readFailed, keepFailed, kept = [], refusal }) {
  if (readFailed === undefined) return undefined;
  if (keepFailed !== undefined) return `a read of yours was not written${refusal === undefined ? '' : `, as the board refused it, ${refusal.code}: ${refusal.message},`} and could not be kept on this machine, so it is not asked for again: ${keepFailed}`;
  if (kept.length === 0) return `a read of yours was not written: ${readFailed}`;
  if (refusal !== undefined) return `the board refused a read of yours, ${refusal.code}: ${refusal.message}; put that right, and the read, kept on this machine, is asked for again by itself`;
  return `a read of yours is not written yet, as ${readFailed}; it is kept on this machine and asked for again by itself`;
}

/**
 * Whether the turn event failed for what the read did, as a board that refused or never answered both. A read
 * the deadline came before was not asked for as the board had not answered by then, so it shares a give-up's cause.
 */
function sharesCause({ readFailed, refusal, turnFailed }) {
  const read = readFailed === NOT_ASKED ? GIVEN_UP : readFailed;
  return turnFailed === read || turnFailed === refusal?.message || read?.endsWith(`: ${turnFailed}`) === true;
}

/** What each event of a turn that the board did not record is, and what that leaves the member's state as; one within a turn is not told. */
const TURN_EVENTS = Object.freeze({
  'turn-started': { subject: 'the start of your turn', means: "the turn's next event that the board records starts it" },
  'turn-ended': { subject: 'the end of your turn', means: "others see you working until your turn's claim lapses, unless a later event of yours is recorded first" },
  'harness-ended': { subject: 'the end of your session', means: 'others see you offline once the board finds its process gone, and deaf where it cannot look' },
});
