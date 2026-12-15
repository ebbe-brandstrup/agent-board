import { BoardRefusal } from '../refusal.mjs';
import { framedIds } from './frame.mjs';
import { promptOf } from './harness-rows.mjs';

/**
 * The refusals `markRead` gives about one message: it is not one the reader may mark, or not one
 * the board holds. Any other refusal, such as a missing credential or an unreachable board, is the
 * door's and would refuse every message alike.
 */
const REFUSALS_OF_A_MESSAGE = new Set(['unknown-message', 'not-granted']);

/**
 * Writes read for the messages a session shows it has: each message framed in the text of the
 * session's own prompt-side event, read as the harness's row says, is marked read by the session's
 * member. Nothing else writes read, so a hand-over that never reached a session leaves it unwritten.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member the session's member
 * @param {object} input.harness the harness's row
 * @param {string} input.input what the prompt-side event gave on standard input
 * @param {(path: string) => Promise<string>} [input.readFile] reads the file a row's event names, which only a row that reads a transcript needs
 * @returns {Promise<{ read: string[], queued: string[], refused: { id: string, refused: string }[] }>}
 *   the ids the board recorded read, the ids whose read it holds to record later, and each id the
 *   board refused to mark with the refusal's code, such as `not-granted` for a message to another
 *   member; one id's refusal does not stop the others
 * @throws {BoardRefusal} `bad-invocation` for input the row's event does not give; a refusal that
 *   concerns the door rather than one message, such as `no-credential` or `no-board`, as it is; any
 *   error that is not a refusal
 */
export async function readFromPrompt({ port, member, harness, input, readFile }) {
  const outcome = { read: [], queued: [], refused: [] };
  for (const id of framedIds(await promptOf(harness, input, { readFile }))) {
    try {
      const { recorded } = await port.markRead(id, member);
      outcome[recorded ? 'read' : 'queued'].push(id.toString());
    } catch (error) {
      if (!(error instanceof BoardRefusal && REFUSALS_OF_A_MESSAGE.has(error.code))) throw error;
      outcome.refused.push({ id: id.toString(), refused: error.code });
    }
  }
  return outcome;
}

/**
 * The read step of a receiver its session's event arms: writes read as `readFromPrompt` does.
 * Reading and arming are independent, so a read step that fails does not stop the receiver from
 * arming: its error is reported instead of thrown. It has no time limit of its own: each read waits
 * for its outcome as `markRead` does, without a limit while a live forwarder has not decided it, so
 * the receiver arms only once every read is answered (TECH_DEBT), unless the command has a time limit.
 * Then a read the forwarder has not decided by the command's deadline is answered queued, its
 * request left on the board for the forwarder, and the receiver, with no time left, ends at its
 * timeout without arming.
 *
 * @param {object} input as `readFromPrompt` takes it
 * @returns {Promise<{ read: string[], queued: string[], refused: { id: string, refused: string }[],
 *   readFailed?: string }>} as `readFromPrompt` answers, and where the read step failed, nothing
 *   read and why
 */
export async function readForReceiver(input) {
  try {
    return await readFromPrompt(input);
  } catch (error) {
    return { read: [], queued: [], refused: [], readFailed: error.message };
  }
}
