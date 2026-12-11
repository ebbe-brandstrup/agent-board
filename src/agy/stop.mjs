/**
 * Whether the agent is sent back, at the end of its turn, to start a receiver.
 *
 * Only where the member is not present, so no receiver of the member runs, whatever else runs in the
 * background. A present member's receiver runs in this session or, misconfigured, in another of the
 * same member, which this one does not take over.
 *
 * And only where something changed since the conversation last sent the agent back: a receiver of
 * the member was armed since, so the last request was answered, or a person typed a prompt since.
 * An agent that does not start the receiver, or a receiver refused before it arms, is therefore sent
 * back once and then not again until a person types, so a conversation sends the agent back at most
 * one more time than receivers were armed and prompts typed in it, whatever the harness allows a turn.
 *
 * @param {object} input
 * @param {boolean} input.present whether the member is present
 * @param {{ armed: string | null, prompts: number }} input.now the member's armed receiver and the
 *   prompts typed into the conversation, as they stand
 * @param {{ armed: string | null, prompts: number } | undefined} input.last the same, as they stood
 *   when the conversation last sent the agent back, undefined where it never did
 * @returns {'start' | 'nothing'}
 */
export function stopDecision({ present, now, last }) {
  if (present) return 'nothing';
  if (last === undefined) return 'start';
  return now.armed !== last.armed || now.prompts > last.prompts ? 'start' : 'nothing';
}
