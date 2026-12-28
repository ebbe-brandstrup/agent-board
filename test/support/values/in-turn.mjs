/**
 * Runs every step of a cleanup, each after the one before has settled, whatever the steps before it
 * did, so a step that throws leaves none of the later ones undone, such as a board whose port fails
 * to close still having its forwarders stopped.
 *
 * @param {(() => unknown)[]} steps in the order they must run
 * @returns {Promise<void>} resolves once every step has succeeded. Rejects, once every step has run,
 *   with the one error where one step threw, or with an `AggregateError` of every error, its message
 *   giving each one's, in the order the steps ran, where several threw.
 */
export async function allInTurn(steps) {
  const errors = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, `more than one step of a cleanup failed: ${errors.map((error) => error?.message ?? String(error)).join('; ')}`);
}
