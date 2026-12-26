/** What the flow every harness runs asks whether a harness offers, and how a row's answer is read. */

/**
 * What the flow every harness runs asks of a row's `offers`: taking a session up by resuming it, by
 * continuing the workspace's last one, and by forking it; compacting while a turn runs; keeping
 * the receiver that served a session across its compaction; starting the session again in its own
 * process with a command typed between turns; telling the board a turn its user
 * aborted has ended; waking the session after an abort with no prompt typed; ending a turn whose
 * model refused it; and recording its harness's end when it exits, between turns, mid-turn or after a
 * message was handed to it; and keeping what the owner types to it as threads (`turns` in its row).
 */
export const OFFERS = Object.freeze(['resume', 'continue', 'fork', 'compactionMidTurn', 'compactionKeepingReceiver', 'restartInProcess', 'abortEndsTurn', 'wakeAfterAbort', 'endOnModelError', 'exitRecorded', 'tellsUser', 'ownerThreads']);

/**
 * Whether a case of `what` is left out for the harness `setup`, as `node:test`'s `skip` takes it:
 * false where the row offers it, otherwise the row's reason.
 *
 * @param {{ offers?: Record<string, unknown> }} setup a row of `HARNESS_SETUPS`
 * @param {string} what one of `OFFERS`
 * @returns {false | string}
 * @throws {Error} where `what` is not one of `OFFERS`, or the row says neither true nor a reason for it, so a row that
 *   does not say is never read as offering it
 */
export function leftOutUnlessOffered(setup, what) {
  if (!OFFERS.includes(what)) throw new Error(`the flow does not ask whether a harness offers ${what}; it asks about ${OFFERS.join(', ')}`);
  const offered = setup.offers?.[what];
  if (offered === true) return false;
  if (typeof offered === 'string' && offered.length > 0) return offered;
  throw new Error(`a harness's row says whether it offers ${what}, true or the reason it does not; it says ${JSON.stringify(offered)}`);
}

/**
 * Whether a case of what a harness does where it does not offer `what` is left out for `setup`, as
 * `node:test`'s `skip` takes it: false where the row gives a reason it does not offer it, and where
 * it offers it, a reason naming the offer, whose own case holds the harness instead.
 *
 * @param {{ offers?: Record<string, unknown> }} setup a row of `HARNESS_SETUPS`
 * @param {string} what one of `OFFERS`
 * @returns {false | string}
 * @throws {Error} as `leftOutUnlessOffered` throws
 */
export function leftOutWhereOffered(setup, what) {
  return leftOutUnlessOffered(setup, what) === false ? `the harness offers ${what}, which the flow holds it to instead` : false;
}
