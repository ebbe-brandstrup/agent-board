/**
 * Resolves once a whole forwarder pass has looked at everything placed on the board before the call.
 *
 * A pass looks at every member's outbox, and a post answers `delivered` only once a pass has decided
 * it, so a marker post made after a fixture was placed and answered with its id and no `queued` has
 * been decided by a pass that began after the fixture. What a case claims the board did not do
 * with the fixture is then true of a whole pass, not of however long a case chose to wait.
 *
 * @param {{ run: (args: string[]) => Promise<{ status: number, value: object }> }} board
 * @param {{ from: string, to: string }} marker a sender and a receiver the grants let post and be posted to,
 *   and whose messages the case does not look at
 * @returns {Promise<string>} the marker's id
 * @throws {Error} where the marker was refused or left queued, as no forwarder passed over it
 */
export async function afterAPass(board, { from, to }) {
  const { status, value } = await board.run(['post', '--from', from, '--to', to, 'a pass marker']);
  if (status !== 0 || value.queued !== undefined) {
    throw new Error(`the pass marker from ${from} was not delivered by a forwarder pass: ${JSON.stringify(value)}`);
  }
  return value.id;
}
