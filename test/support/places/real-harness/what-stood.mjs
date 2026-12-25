import { NO_CASE, settles } from '../../values/watchdog.mjs';

/**
 * What stood when a flow's case failed, as lines for the case's diagnostics: the window's screen,
 * `member`'s record, what its session's run was handed, the receivers running, and the last turns
 * the model was asked for, so a failed wait tells a session that never began from one the board did
 * not serve.
 *
 * Each read is made on its own and bounded by the watchdog on its own, so a read that fails or
 * hangs is named as such and the others are still shown. A missing `window` or `harness` is shown as
 * missing.
 *
 * @param {{ board: object, member: string, harness?: object, window?: object }} stood
 * @returns {Promise<string[]>}
 */
export async function whatStood({ board, member, harness, window }) {
  const sessionNow = async () => (await board.memberRecord(member))?.session;
  const reads = await Promise.all([
    readOf('the window shows', () => window?.screen() ?? 'no window'),
    readOf("the member's record", () => board.memberRecord(member)),
    readOf("what the session's run was handed", async () => board.handedTo(member, await sessionNow())),
    readOf('the receivers running', () => harness?.receivers() ?? 'no harness'),
    readOf('the last turns the model was asked for', () => harness?.model.turns.slice(-3).map(lastTurn) ?? 'no harness'),
  ]);
  return reads.flat();
}

/** `what`, and what `value` found as indented lines, blank ones left out; or why it could not be read. */
async function readOf(what, value) {
  try {
    const found = await settles(NO_CASE, Promise.resolve().then(value), what);
    return [`${what}:`, ...linesOf(found).map((line) => `  ${line}`)];
  } catch (error) {
    return [`${what}: could not be read: ${error.message}`];
  }
}

const linesOf = (found) => (typeof found === 'string' ? found : JSON.stringify(found, null, 1)).split('\n').filter((line) => line.trim() !== '');

/** A turn's decision and the end of its text, where the newest part of a prompt is. */
const lastTurn = ({ text, decision }) => ({ text: text?.slice(-400), decision });
