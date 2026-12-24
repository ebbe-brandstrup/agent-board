import { isOfOneMessage } from '../refusal.mjs';
import { framedIds } from './frame.mjs';
import { readOf } from './reads.mjs';

/**
 * Writes read for the messages a session shows it has: each message framed in what the session's
 * model was shown, read from the event as the harness's row says (`readOf`), is marked read by the
 * session's member. Nothing else writes read, so a hand-over that never reached a session leaves it
 * unwritten. Once every read is answered, recorded, held or refused for its message, the row's read
 * source is told so, as a transcript's record of how far reads were told moves only then.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member the session's member
 * @param {object} input.harness the harness's row
 * @param {string} input.input what the event gave on standard input
 * @param {(path: string) => Promise<string>} [input.readFile] reads the file a row's event names, which only a row that reads a transcript needs
 * @param {(path: string, text: string) => Promise<void>} [input.writeFile] writes a file beside the conversation, which only a row that reads a transcript needs
 * @returns {Promise<{ read: string[], queued: string[], refused: { id: string, refused: string }[] }>}
 *   the ids the board recorded read, the ids whose read it holds to record later, whatever the reason it waits, and each id the
 *   board refused to mark with the refusal's code, such as `not-granted` for a message to another
 *   member; one id's refusal does not stop the others
 * @throws {BoardRefusal} `bad-invocation` for input the row's event does not give; a refusal that
 *   concerns the door rather than one message (`isOfOneMessage`), which would refuse every message
 *   alike, such as `no-board`, or `not-granted` for a credential the server refuses, as it is; any
 *   error that is not a refusal
 */
export async function readWhatWasShown({ port, member, harness, input, readFile, writeFile }) {
  const outcome = { read: [], queued: [], refused: [] };
  const { text, answered } = await readOf(harness, input, { readFile, writeFile });
  for (const id of framedIds(text)) {
    try {
      const { recorded } = await port.markRead(id, member);
      outcome[recorded ? 'read' : 'queued'].push(id.toString());
    } catch (error) {
      if (!isOfOneMessage(error)) throw error;
      outcome.refused.push({ id: id.toString(), refused: error.code });
    }
  }
  await answered();
  return outcome;
}

/**
 * The read step of a receiver its session's event arms: writes read as `readWhatWasShown` does.
 * Reading and arming are independent, so a read step that fails does not stop the receiver from
 * arming: its error is reported instead of thrown. It has no time limit of its own: each read waits
 * for its outcome as `markRead` does, without a limit while a live forwarder has not decided it, so
 * the receiver arms only once every read is answered (TECH_DEBT), unless the command has a time limit.
 * Then a read the forwarder has not decided by the command's deadline is answered queued, its
 * request left on the board for the forwarder, and the receiver, with no time left, ends at its
 * timeout without arming.
 *
 * @param {object} input as `readWhatWasShown` takes it
 * @returns {Promise<{ read: string[], queued: string[], refused: { id: string, refused: string }[],
 *   readFailed?: string }>} as `readWhatWasShown` answers, and where the read step failed, nothing
 *   read and why
 */
export async function readForReceiver(input) {
  try {
    return await readWhatWasShown(input);
  } catch (error) {
    return { read: [], queued: [], refused: [], readFailed: error.message };
  }
}
