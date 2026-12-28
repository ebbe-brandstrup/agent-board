import { BoardRefusal } from '../refusal.mjs';
import { needsItsOwnReceiver } from '../receiver/own-receiver.mjs';
import { isAnotherConversation } from '../receiver/place.mjs';

/** The triggers `reachDecision` accepts. */
export const REACH_TRIGGERS = Object.freeze(['session-start', 'first-model-call', 'turn-end']);

/**
 * Whether a conversation is recorded as prompted at the given trigger, so that it is the last prompted of its agy process,
 * whose receiver serves the member first (`placeOf`).
 *
 * A conversation starts because its user typed its first prompt, as after `/new` and `/clear`, and one its user has gone
 * back to is prompted. The end of a background command begins a turn too, in a conversation its user may have left, so
 * that turn claims nothing.
 *
 * @param {{ trigger: 'session-start' | 'first-model-call' | 'turn-end', begunByAPrompt: boolean }} input
 *   `begunByAPrompt` says whether the turn about to ask its model was begun by a prompt (`begunByAPrompt`)
 * @returns {boolean}
 */
export function countsAsPrompted({ trigger, begunByAPrompt }) {
  return trigger === 'session-start' || (trigger === 'first-model-call' && begunByAPrompt);
}

/**
 * Whether an agy hook tells the agent to start its receiver at the given trigger.
 *
 * Only where this conversation needs a receiver of its own (`needsItsOwnReceiver`), as a fork, clear or `/new` starts a
 * new conversation in the same agy process while the old one's receiver runs on. Not where another conversation holds the
 * member's record and this one's receiver runs, since it stands by and serves in its turn (`placeOf`): a second one would
 * end the first, whose end begins a turn.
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
 * @param {boolean} [input.receiverRuns] whether the receiver this conversation's agent started in this process still runs
 *   (`receiverRuns`)
 * @returns {'start' | 'nothing'}
 * @throws {BoardRefusal} `bad-invocation` for an unknown `trigger`
 */
export function reachDecision({ presence, here, trigger, now, last, receiverRuns = false }) {
  if (!REACH_TRIGGERS.includes(trigger)) {
    throw new BoardRefusal('bad-invocation', `unknown reach trigger ${JSON.stringify(trigger)}; the triggers are ${REACH_TRIGGERS.join(', ')}`);
  }
  if (!needsItsOwnReceiver(presence, { session: here.conversation, harness: here.harness })) return 'nothing';
  if (receiverRuns && isAnotherConversation(presence, { session: here.conversation, harness: here.harness })) return 'nothing';
  if (last === undefined) return 'start';
  if (now.runKey !== undefined && now.runKey !== last.runKey) return 'start';
  return now.armed !== last.armed || now.prompts > last.prompts ? 'start' : 'nothing';
}
