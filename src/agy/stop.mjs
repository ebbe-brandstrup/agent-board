import { reachDecision } from './reach-decision.mjs';

/**
 * Whether the agent is sent back, at the end of its turn, to start a receiver.
 *
 * Delegates to `reachDecision` with trigger `'turn-end'`.
 *
 * @param {object} input
 * @param {{ present: boolean, session?: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.presence
 *   whether the member is present, and the session and harness process its record names, as the
 *   board's `ownPresence` reads them from the member's own record
 * @param {{ conversation: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.here
 *   this conversation, and the agy process it runs in, undefined where it cannot be read
 * @param {{ armed: string | null, prompts: number, runKey?: string }} input.now the member's armed
 *   receiver and how often the conversation was prompted (`timesPrompted`), as they stand
 * @param {{ armed: string | null, prompts: number, runKey?: string } | undefined} input.last the
 *   same, as they stood when the conversation last sent the agent back, undefined where it never did
 * @returns {'start' | 'nothing'}
 */
export function stopDecision({ presence, here, now, last }) {
  return reachDecision({ presence, here, trigger: 'turn-end', now, last });
}
