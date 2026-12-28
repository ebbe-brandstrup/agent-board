import { BoardRefusal } from '../refusal.mjs';
import { needsItsOwnReceiver } from '../receiver/own-receiver.mjs';

/** The triggers `reachDecision` accepts. */
export const REACH_TRIGGERS = Object.freeze(['session-start', 'first-model-call', 'turn-end']);

/**
 * Whether a conversation becomes the newest of its agy process at the given trigger, which is the one the process's
 * user is in, and whose receiver serves the member (`runSuperseded`).
 *
 * A conversation starts because its user typed its first prompt, as after `/new`, `/fork` and `/clear`, and one its user
 * has gone back to is prompted. The end of a background command begins a turn too, in a conversation its user may have
 * left: the receiver of a conversation another has superseded ends, so that turn claims nothing, or the two would take
 * the receiver from each other for as long as the process lives.
 *
 * @param {{ trigger: 'session-start' | 'first-model-call' | 'turn-end', begunByAPrompt: boolean }} input
 *   `begunByAPrompt` says whether the turn about to ask its model was begun by a prompt (`begunByAPrompt`)
 * @returns {boolean}
 */
export function becomesNewest({ trigger, begunByAPrompt }) {
  return trigger === 'session-start' || (trigger === 'first-model-call' && begunByAPrompt);
}

/**
 * Whether an agy hook tells the agent to start its receiver at the given trigger.
 *
 * Never where another conversation of its process has superseded this one, since a receiver it started would be retired
 * at once or retire the newer one's. Otherwise only where this conversation needs a receiver of its own
 * (`needsItsOwnReceiver`), as a fork, clear or `/new` starts a new conversation in the same agy process while leaving the
 * old one's receiver attached.
 *
 * And only where `last`, the last telling the trigger is weighed against, was made for another run (`runKey`), armed
 * receiver or prompt count: a new run started, a receiver was armed since, or the conversation was prompted since, by a
 * person or by a message of the board. The hooks keep two such records, one of the tellings as a turn begins and one of
 * those as it ends, so an agent told as its turn began, which ends the turn with no receiver armed, is told once more. A receiver that ends as its turn does has its message reach the agent beside the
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
 *   same, as they stood when the conversation last told the agent at this end of a turn, undefined where it never did
 * @param {boolean} [input.superseded] whether another conversation is the newest of the process (`runSuperseded`)
 * @returns {'start' | 'nothing'}
 * @throws {BoardRefusal} `bad-invocation` for an unknown `trigger`
 */
export function reachDecision({ presence, here, trigger, now, last, superseded = false }) {
  if (!REACH_TRIGGERS.includes(trigger)) {
    throw new BoardRefusal('bad-invocation', `unknown reach trigger ${JSON.stringify(trigger)}; the triggers are ${REACH_TRIGGERS.join(', ')}`);
  }
  if (superseded) return 'nothing';
  if (!needsItsOwnReceiver(presence, { session: here.conversation, harness: here.harness })) return 'nothing';
  if (last === undefined) return 'start';
  if (now.runKey !== undefined && now.runKey !== last.runKey) return 'start';
  return now.armed !== last.armed || now.prompts > last.prompts ? 'start' : 'nothing';
}
