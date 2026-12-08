import { EMPTY_WAKE_RECORD, handedIds, parseWakeRecord, serialiseWakeRecord } from '../wake-record.mjs';
import { isLive, isUnansweredInTime, isWrongLastSequence } from './board-client.mjs';
import { BUCKETS } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * A member's wake record on the NATS board (`wake-record.mjs`): one key in the `wakes` bucket,
 * written only with the member's credential. A change is committed against the revision it was made
 * from, which the bucket refuses where another write came first, so of receivers changing the
 * record at once exactly one commits on each revision and the other changes the record again. It is
 * read through the bucket's stream leader, so a read after a commit sees it.
 *
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member
 * @param {(ids: string[]) => Promise<Set<string>>} readAmong which of the ids the record holds the
 *   board holds read
 */
export function wakeRecordsOf(client, member, readAmong) {
  const key = SUBJECTS.memberKey(member);

  /**
   * @returns {Promise<{ record: import('../wake-record.mjs').WakeRecord, revision: number }>} the record,
   *   and the revision of the key's last entry, 0 where it has none
   */
  async function read() {
    const [entry] = await client.list(`KV_${BUCKETS.wakes}`, `$KV.${BUCKETS.wakes}.${key}`, { lastPerSubject: true });
    if (entry === undefined) return { record: EMPTY_WAKE_RECORD, revision: 0 };
    return { record: isLive(entry) ? parseWakeRecord(new TextDecoder().decode(entry.data)) : EMPTY_WAKE_RECORD, revision: entry.seq };
  }

  /**
   * Changes the record and commits it whole, changing it again where another commit came first.
   *
   * @param {(record: object, read: Set<string>) => object | undefined} change undefined refuses the change
   * @returns {Promise<boolean>} whether the change was committed
   */
  async function change(changeOf) {
    for (;;) {
      const { record, revision } = await read();
      const changed = changeOf(record, await readAmong(handedIds(record)));
      if (changed === undefined) return false;
      if (await committed(revision, serialiseWakeRecord(changed))) return true;
    }
  }

  /**
   * Writes the record where the key's last entry is still `revision`, 0 meaning none. A first record
   * is written this way too, rather than with the bucket's own create, which reads the key back
   * where another write came first, with a request the member's credential does not grant.
   *
   * A write is conditional on the revision it names, so it is not asked again where its answer is
   * late: the server may have taken it, and asking again would be refused as another writer's win.
   * The answer is found by reading what the key holds: the text written is the commit's.
   */
  async function committed(revision, text) {
    const bucket = await client.bucket(BUCKETS.wakes);
    try {
      await bucket.put(key, text, { previousSeq: revision });
      return true;
    } catch (error) {
      if (isWrongLastSequence(error)) return false;
      if (!isUnansweredInTime(error)) throw error;
      return heldAfter(revision, text);
    }
  }

  /** Whether the key holds `text` as a revision past `revision`: the write whose answer was lost was taken. */
  async function heldAfter(revision, text) {
    const { record, revision: now } = await read();
    return now > revision && serialiseWakeRecord(record) === text;
  }

  return { read, change };
}
