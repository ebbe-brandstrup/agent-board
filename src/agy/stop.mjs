import { isSameProcess } from '../member-record.mjs';

/**
 * Whether the agent is sent back, at the end of its turn, to start a receiver.
 *
 * Only where its conversation needs one: where the member is not present, or is present for
 * another conversation of this same agy process. A fork and a clear each start a new conversation in
 * the process, leaving the old conversation's receiver attached and waking a conversation nobody
 * watches, so the new one starts its own, which retires the old. A member present for a
 * conversation of another agy process, or of a process this one cannot tell from its own, is that
 * session's, misconfigured with the same member, which this one does not take over: two sessions
 * taking one receiver from each other would each wake the other in turn.
 *
 * And only where something changed since the conversation last sent the agent back: a receiver of
 * the member was armed since, so the last request was answered, or a person typed a prompt since.
 * An agent that does not start the receiver, or a receiver refused before it arms, is therefore sent
 * back once and then not again until a person types, so a conversation sends the agent back at most
 * one more time than receivers were armed and prompts typed in it, whatever the harness allows a turn.
 *
 * @param {object} input
 * @param {{ present: boolean, session?: string, harness?: import('../member-record.mjs').HarnessProcess }} input.presence
 *   whether the member is present, and the session and harness process its record names, as the
 *   board's `present` reads them from one record
 * @param {{ conversation: string, harness?: import('../member-record.mjs').HarnessProcess }} input.here
 *   this conversation, and the agy process it runs in, undefined where it cannot be read
 * @param {{ armed: string | null, prompts: number }} input.now the member's armed receiver and the
 *   prompts typed into the conversation, as they stand
 * @param {{ armed: string | null, prompts: number } | undefined} input.last the same, as they stood
 *   when the conversation last sent the agent back, undefined where it never did
 * @returns {'start' | 'nothing'}
 */
export function stopDecision({ presence, here, now, last }) {
  if (!needsItsOwnReceiver(presence, here)) return 'nothing';
  if (last === undefined) return 'start';
  return now.armed !== last.armed || now.prompts > last.prompts ? 'start' : 'nothing';
}

function needsItsOwnReceiver({ present, session, harness }, here) {
  if (!present) return true;
  return session !== here.conversation && isSameProcess(harness, here.harness);
}
