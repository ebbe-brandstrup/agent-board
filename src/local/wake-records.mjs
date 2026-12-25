import { BoardId } from '../ids.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { EMPTY_WAKE_RECORD, handedIds, parseWakeRecord, serialiseWakeRecord } from '../wake-record.mjs';
import { ownFoldersOf, requireOwnFolders, writerInOwnFolders } from './board-folders.mjs';
import { commitOwnedRecord, readOwnedRecord, readWholeOwnedRecord } from './owned-record.mjs';
import { stateFolderRefusal } from './state-folder.mjs';
import { readViews } from './view-reads.mjs';

/**
 * A member's wake record on the local board (`wake-record.mjs`), kept in the member's state folder
 * as `owned-record.mjs` keeps a record: the record whole at each version, each commit made on the
 * version it was changed from. Of commits on one version exactly one lands, and a commit on a
 * version any later commit has passed over lands nothing. No reader or writer holds anything another
 * process waits on, so a member process stopped at any point of a read or a commit holds back none of
 * the member's other receivers. The place keeps the latest version alone, so the record does not
 * grow with the commits made.
 *
 * A read and a commit take the member's own folders, as `ownFoldersOf` gives them; a change asks for
 * them itself. Each refuses `bad-record` for a record whose text the board did not write, and for a
 * place that holds no whole version where something other than a commit left it so.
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

/**
 * Changes the member's wake record and commits it whole, reading it again and changing it again
 * where another of the member's receivers committed first.
 *
 * @param {(record: object, read: Set<string>) => object | undefined} change the record changed, given
 *   the ids it holds whose read the views show; undefined refuses the change
 * @returns {Promise<boolean>} whether the change was committed
 */
export async function changeWakeRecord(folder, member, change, timing) {
  const own = await ownFoldersOf(folder, member);
  for (;;) {
    const { record, version } = await readWakeRecord(own);
    const changed = change(record, await readAmong(folder, own.member, handedIds(record)));
    if (changed === undefined) return false;
    if (await commitWakeRecord(own, version, changed, timing.clock.now)) return true;
  }
}

/**
 * The ids among `ids` whose read the views show. An id the member's head lists unread is not read,
 * so only the others are looked up: a member handed thousands of messages it has not read reads one
 * head, not thousands of messages.
 */
async function readAmong(folder, member, ids) {
  return readViews(folder, async (views) => {
    const listedUnread = new Set((await views.head(member)).unread);
    const read = new Set();
    for (const id of ids.filter((each) => !listedUnread.has(each))) {
      const message = await views.message(BoardId.parse(id), ['post', 'read']);
      if ('read' in message.facts()) read.add(id);
    }
    return read;
  });
}

/**
 * The member's wake record as a reader that writes nothing reads it, such as the board's forwarder,
 * which runs as whichever user owns the board and is not the member's. A record is taken only from a
 * state folder that is the member's.
 *
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @param {import('../member-id.mjs').MemberId} member
 * @returns {Promise<{ record: import('../wake-record.mjs').WakeRecord } | { unreadable: string }>} the
 *   record, the empty one where none was ever committed; or why it cannot be read: its place holds no
 *   whole version, may not be read, or holds text the board did not write, or the state folder is
 *   not the member's
 */
export async function wakeRecordAsRead(folder, member) {
  const { text, damaged, unreadable } = await readOwnedRecord(folder.wakes(member));
  const why = damaged ?? unreadable;
  if (why !== undefined) return { unreadable: `the member's wake record ${why}` };
  if (text === undefined) return { record: EMPTY_WAKE_RECORD };
  const refusal = await stateFolderRefusal(folder, member);
  if (refusal !== undefined) return { unreadable: refusal.message };
  try {
    return { record: parseWakeRecord(text) };
  } catch (error) {
    if (error instanceof BoardRefusal) return { unreadable: error.message };
    throw error;
  }
}
