import { BoardRefusal } from '../refusal.mjs';
import { EMPTY_WAKE_RECORD, parseWakeRecord, serialiseWakeRecord } from '../wake-record.mjs';
import { requireOwnFolders, writerInOwnFolders } from './board-folders.mjs';
import { commitOwnedRecord, readWholeOwnedRecord } from './owned-record.mjs';

/**
 * A member's wake record on the local board (`wake-record.mjs`), kept in the member's state folder
 * as `owned-record.mjs` keeps a record: the record whole at each version, each commit made on the
 * version it was changed from. Of commits on one version exactly one lands, and a commit on a
 * version any later commit has passed over lands nothing. No reader or writer holds anything another
 * process waits on, so a member process stopped at any point of a read or a commit holds back none of
 * the member's other receivers. The place keeps the latest version alone, so the record does not
 * grow with the commits made.
 *
 * Every operation takes the member's own folders, as `ownFoldersOf` gives them, and refuses
 * `bad-record` for a record whose text the board did not write, and for a place that holds no whole
 * version where something other than a commit left it so.
 */

/**
 * Reads the member's wake record.
 *
 * @param {import('./board-folders.mjs').OwnFolders} own the member's own folders, as `ownFoldersOf` gives them
 * @returns {Promise<{ record: import('../wake-record.mjs').WakeRecord, version: number }>} the record,
 *   and its version, -1 where none was ever committed
 * @throws {TypeError} where `own` is not from `ownFoldersOf`
 */
export async function readWakeRecord(own) {
  const place = requireOwnFolders(own).wakes;
  const { text, version } = await readWholeOwnedRecord(place, { damaged: (what) => new BoardRefusal('bad-record', `the member's wake record ${what}`) });
  return { record: text === undefined ? EMPTY_WAKE_RECORD : parseWakeRecord(text), version };
}

/**
 * Commits `record` as the version after `version`.
 *
 * @param {import('./board-folders.mjs').OwnFolders} own the member's own folders, as `ownFoldersOf` gives them
 * @param {number} version the version the record was changed from, as `readWakeRecord` read it; -1 for none
 * @param {import('../wake-record.mjs').WakeRecord} record
 * @param {() => number} now milliseconds since the epoch, which stamps the commit's temporary files
 * @returns {Promise<boolean>} true once committed; false, writing nothing, where the record is no
 *   longer at `version`
 * @throws {TypeError} where `own` is not from `ownFoldersOf`
 * @throws {BoardRefusal} `bad-record` as `commitOwnedRecord` refuses a place it cannot land in
 */
export async function commitWakeRecord(own, version, record, now) {
  return commitOwnedRecord(writerInOwnFolders(own), own.wakes, version, serialiseWakeRecord(record), now);
}
