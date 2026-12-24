import { needsItsOwnReceiver } from '../receiver/own-receiver.mjs';

/**
 * Whether the agent is sent back, at the end of its turn, to start a receiver.
 *
 * Only where its conversation needs a receiver of its own (`needsItsOwnReceiver`), as a fork and a
 * clear each start a new conversation in the agy process and leave the old one's receiver attached.
 *
 * And only where something changed since the conversation last sent the agent back: a receiver of
 * the member was armed since, so the last request was answered, or a person typed a prompt since.
 * An agent that does not start the receiver, or a receiver refused before it arms, is therefore sent
 * back once and then not again until a person types, so a conversation sends the agent back at most
 * one more time than receivers were armed and prompts typed in it, whatever the harness allows a turn.
 *
 * @param {object} input
 * @param {{ present: boolean, session?: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.presence
 *   whether the member is present, and the session and harness process its record names, as the
 *   board's `ownPresence` reads them from the member's own record
 * @param {{ conversation: string, harness?: import('../process-identity.mjs').HarnessProcess }} input.here
 *   this conversation, and the agy process it runs in, undefined where it cannot be read
 * @param {{ armed: string | null, prompts: number }} input.now the member's armed receiver and the
 *   prompts typed into the conversation, as they stand
 * @param {{ armed: string | null, prompts: number } | undefined} input.last the same, as they stood
 *   when the conversation last sent the agent back, undefined where it never did
 * @returns {'start' | 'nothing'}
 */
export function stopDecision({ presence, here, now, last }) {
  if (!needsItsOwnReceiver(presence, { session: here.conversation, harness: here.harness })) return 'nothing';
  if (last === undefined) return 'start';
  return now.armed !== last.armed || now.prompts > last.prompts ? 'start' : 'nothing';
}

