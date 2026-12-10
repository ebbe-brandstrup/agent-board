/**
 * Whether the agent is sent back, at the end of its turn, to start a receiver: where the member is
 * not present, so no receiver of the member runs whatever else runs in the background, and the
 * agent was not already sent back in this turn, so a start that failed does not loop and the next
 * turn tries again. A present member's receiver runs in this session or, misconfigured, in another
 * of the same member, which this one does not take over. Whether the session is idle is not asked.
 *
 * @param {{ continuationActive: boolean }} event agy's `Stop` event
 * @param {boolean} present whether the member is present
 * @returns {'start' | 'nothing'}
 */
export function stopDecision({ continuationActive }, present) {
  return !continuationActive && !present ? 'start' : 'nothing';
}
