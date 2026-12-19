/**
 * Resolves once every member's requests placed on the board before the call have been looked at by
 * a forwarder pass, by posting two markers in turn, each of which must answer delivered.
 *
 * A board runs one pass at a time, because only the forwarder holding the board's lease runs passes,
 * so a pass begins only after the one before it has ended. A pass reads the members' requests one
 * member after another, in the order the grants give, reads each member's requests once, and a post
 * answers delivered only once a pass has decided it. So the
 * first marker is delivered by a pass that read its sender's requests after the call, and read every
 * member after the sender later still. That pass may have read the members before the sender before
 * the call, and on a board that decides each request as it reads it, it may not yet have read the
 * members after the sender when the marker answers. The second marker is placed after the first is
 * delivered, so a later pass, begun after the first marker was decided, delivers it, and that pass
 * has read every member before the sender since the call. Together the two cover every member
 * whatever the order, so what a case claims the board did not do with what it placed is true of a
 * pass, not of however long a case chose to wait, nor of where its members fall in the grants.
 *
 * @param {() => Promise<{ delivered: boolean, id?: string, answer: unknown }>} postMarker posts one
 *   marker, between members the grants let post and be posted to, whose messages the case does not
 *   look at, and says whether it answered delivered and what the board answered
 * @returns {Promise<string>} the second marker's id
 * @throws {Error} where a marker was refused or left queued, as no forwarder passed over it
 */
export async function afterAWholePass(postMarker) {
  let marker;
  for (const which of ['first', 'second']) {
    marker = await postMarker();
    if (!marker.delivered) throw new Error(`the ${which} pass marker was not delivered by a forwarder pass: ${JSON.stringify(marker.answer)}`);
  }
  return marker.id;
}

/**
 * `afterAWholePass` through the board's `post` command.
 *
 * @param {{ run: (args: string[]) => Promise<{ status: number, value: object }> }} board
 * @param {{ from: string, to: string }} marker the markers' sender and receiver
 * @returns {Promise<string>} the second marker's id
 * @throws {Error} where a marker was refused or left queued
 */
export function afterAPass(board, { from, to }) {
  return afterAWholePass(async () => {
    const { status, value } = await board.run(['post', '--from', from, '--to', to, 'a pass marker']);
    return { delivered: status === 0 && value.queued === undefined, id: value.id, answer: value };
  });
}
