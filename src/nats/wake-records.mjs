import { EMPTY_WAKE_RECORD, handedIds, parseWakeRecord, serialiseWakeRecord } from '../wake-record.mjs';
import { BUCKETS } from './layout.mjs';
import { ownRecordOf } from './own-records.mjs';

/**
 * A member's wake record on the NATS board (`wake-record.mjs`), its key in the `wakes` bucket, kept as
 * `own-records.mjs` says.
 *
 * @param {object} client a member's client
 * @param {import('../member-id.mjs').MemberId} member
 * @param {(ids: string[]) => Promise<Set<string>>} readAmong which of the ids the record holds the
 *   board holds read
 */
export function wakeRecordsOf(client, member, readAmong) {
  const { read, change } = ownRecordOf(client, member, { bucket: BUCKETS.wakes, empty: EMPTY_WAKE_RECORD, parse: parseWakeRecord, serialise: serialiseWakeRecord });
  return {
    read,
    /**
     * @param {(record: object, read: Set<string>) => object | undefined} changeOf the record changed, given
     *   the ids it holds that are read; undefined refuses the change
     * @returns {Promise<boolean>} whether the record is as the change makes it
     */
    change: async (changeOf) => (await change(async (record) => changeOf(record, await readAmong(handedIds(record))))) !== undefined,
  };
}
