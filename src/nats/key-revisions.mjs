import { isUnansweredInTime } from './asking-again.mjs';
import { isWrongLastSequence } from './stream-writes.mjs';

/**
 * Writes `text` under `key` in `bucket` where the key's last entry is still `revision`, 0 meaning
 * none, which the bucket refuses where another write came first. A first value is written this way
 * too, rather than with the bucket's own create, which reads the key back where another write came
 * first, with a request a member's credential does not grant.
 *
 * A write is conditional on the revision it names, so it is not asked again where its answer is
 * late: the server may have taken it, and asking again would be refused as another writer's win.
 * The answer is found by reading what the key holds: the text written is the write's.
 *
 * @param {object} client a member's client
 * @param {{ bucket: string, key: string, revision: number, text: string }} write
 * @param {() => Promise<{ text: string | undefined, revision: number }>} readBack what the key holds
 *   now, and its last entry's revision
 * @returns {Promise<boolean>} whether the key holds `text` as written on `revision`
 */
export async function writtenOnRevision(client, { bucket, key, revision, text }, readBack) {
  try {
    await (await client.bucket(bucket)).put(key, text, { previousSeq: revision });
    return true;
  } catch (error) {
    if (isWrongLastSequence(error)) return false;
    if (!isUnansweredInTime(error)) throw error;
    const now = await readBack();
    return now.revision > revision && now.text === text;
  }
}
