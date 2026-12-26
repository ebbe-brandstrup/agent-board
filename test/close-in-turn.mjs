/**
 * Runs each close in turn, each after the one before has settled. A close that throws does not
 * stop the ones after it, so a case's cleanup cannot leave a board or a process it started running
 * because an earlier step failed.
 *
 * @param {Array<() => Promise<unknown>>} closes the steps of a cleanup, in the order they must run
 * @returns {Promise<void>} resolves once every close has succeeded. Rejects with the one error
 *   where one close threw, or with an `AggregateError` of every error, in the order the closes ran,
 *   where several threw.
 */
export async function closeInTurn(closes) {
  const errors = [];
  for (const close of closes) {
    try {
      await close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'more than one step of a cleanup failed');
}
