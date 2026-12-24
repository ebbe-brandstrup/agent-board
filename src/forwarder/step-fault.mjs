/**
 * What a fault met in a step of a forwarder's pass comes to, from what is known of it: whether it is
 * the run's own stop, whether the pass's report of its progress threw it, as a renewal that failed
 * does, and whether the board raised it, as the server or the connection does.
 *
 * - `stopped`: the run was asked to stop, so the pass ends with what it decided, however the stop
 *   reached the step.
 * - `ends-the-pass`: a report of progress that failed, or a fault of the board, which every later
 *   step would meet too; the pass throws it.
 * - `stepped-past`: any other fault, of this step's own work alone; the pass says it and goes on.
 *
 * @param {{ stop: boolean, fromReportingProgress: boolean, ofTheBoard: boolean }} fault
 * @returns {'stopped' | 'ends-the-pass' | 'stepped-past'}
 */
export function stepFaultComesTo({ stop, fromReportingProgress, ofTheBoard }) {
  if (stop) return 'stopped';
  if (fromReportingProgress || ofTheBoard) return 'ends-the-pass';
  return 'stepped-past';
}
