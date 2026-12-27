import { BoardRefusal } from '../refusal.mjs';
import { needsItsOwnReceiver } from '../receiver/own-receiver.mjs';

/** The triggers `reachDecision` accepts. */
export const REACH_TRIGGERS = Object.freeze(['session-start', 'first-model-call', 'turn-end']);

/**
 * Whether an agy hook tells the agent to start its receiver at the given trigger.
 *
 * Only where this conversation needs a receiver of its own (`needsItsOwnReceiver`), as a fork,
 * clear or `/new` starts a new conversation in the same agy process while leaving the old one's
 * receiver attached.
 *
 * And only where no telling has already been recorded for the same run (`runKey`), armed receiver
 * and prompt count: so a telling made at `session-start` or `first-model-call` is not repeated at
 * `turn-end` unless a new run started, a receiver was armed since, or the conversation was prompted since, by a person
 * or by a message of the board. A receiver that ends as its turn does has its message reach the agent beside the
 * telling, and an agent that answers the message alone is told again, once for that message.
 *
 * @param {object} input
 * @param {{ present: boolean, session?: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.presence
 *   whether the member is present, and the session and harness process its record names, as the
 *   board's `ownPresence` reads them from the member's own record
 * @param {{ conversation: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.here
 *   this conversation, and the agy process it runs in, undefined where it cannot be read
 * @param {'session-start' | 'first-model-call' | 'turn-end'} input.trigger which hook point asks
 * @param {{ armed: string | null, prompts: number, runKey?: string }} input.now the member's armed
 *   receiver, how often the conversation was prompted (`timesPrompted`), and optional run key, as they stand
 * @param {{ armed: string | null, prompts: number, runKey?: string } | undefined} input.last the
 *   same, as they stood when the conversation last told the agent, undefined where it never did
 * @returns {'start' | 'nothing'}
 * @throws {BoardRefusal} `bad-invocation` for an unknown `trigger`
 */
export function reachDecision({ presence, here, trigger, now, last }) {
  if (!REACH_TRIGGERS.includes(trigger)) {
    throw new BoardRefusal('bad-invocation', `unknown reach trigger ${JSON.stringify(trigger)}; the triggers are ${REACH_TRIGGERS.join(', ')}`);
  }
  if (!needsItsOwnReceiver(presence, { session: here.conversation, harness: here.harness })) return 'nothing';
  if (last === undefined) return 'start';
  if (now.runKey !== undefined && now.runKey !== last.runKey) return 'start';
  return now.armed !== last.armed || now.prompts > last.prompts ? 'start' : 'nothing';
}
