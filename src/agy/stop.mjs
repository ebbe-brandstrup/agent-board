/**
 * Whether the agent is sent back, at the end of its turn, to start a receiver: exactly where the
 * member is not present, so no receiver of the member runs, whatever else runs in the background
 * and however often the agent was sent back in the turn. A wake can join a turn the agent was
 * already sent back in, so the turn is no measure of whether a receiver runs. agy itself caps how
 * many times a turn sends the agent back, which bounds what an agent that does not start the
 * receiver costs. A present member's receiver runs in this session or, misconfigured, in another of
 * the same member, which this one does not take over.
 *
 * @param {object} event agy's `Stop` event, whose fields do not change the decision
 * @param {boolean} present whether the member is present
 * @returns {'start' | 'nothing'}
 */
export function stopDecision(event, present) {
  return present ? 'nothing' : 'start';
}
