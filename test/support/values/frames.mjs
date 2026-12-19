/** What a header says the board verified a sender by, for each way it verifies one, written out by hand. */
const VOUCHED = Object.freeze({
  'os-user': 'verified by the board by its operating-system user',
  credential: 'verified by the board by its credential',
  'grants-alone': 'not verified, taken by the board on the grants alone',
  recorded: 'not verified, recorded by the member whose session it was typed into',
});

/** What a header says for `verifiedBy`; refuses one the board has no wording for. */
function vouchedFor(verifiedBy) {
  if (!Object.hasOwn(VOUCHED, verifiedBy)) throw new Error(`"${verifiedBy}" is not a way the board verifies a sender: ${Object.keys(VOUCHED).join(', ')}`);
  return VOUCHED[verifiedBy];
}

/**
 * A message of one line as a session is shown it, written out by hand: its header, its text marked
 * as the sender's, and the line closing it, each line ended with `lineEnd`, as the harness carries a
 * line end.
 *
 * @param {{ id: string, thread: string }} posted the message's id and thread, as `board post` answers them
 * @param {{ from: string, text: string, verifiedBy: string, lineEnd?: string }} message its sender, its
 *   one line of text, and what the board verified the sender by: `os-user`, `credential`, `grants-alone` or `recorded`
 * @returns {string}
 * @throws {Error} for a `verifiedBy` that is none of those
 */
export function frameShown({ id, thread }, { from, text, verifiedBy, lineEnd = '\n' }) {
  return `Message ${id} on thread ${thread} from ${from}, ${vouchedFor(verifiedBy)}, ${`| ${text}`.length} characters follow:${lineEnd}| ${text}${lineEnd}End of message ${id}.`;
}
