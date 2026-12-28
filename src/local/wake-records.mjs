import { BoardId } from '../ids.mjs';
import { isUnread, KINDS_ENDING_UNREAD } from '../outcomes.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { EMPTY_WAKE_RECORD, handedIds, parseWakeRecord, serialiseWakeRecord } from '../wake-record.mjs';
import { ownRecords } from './own-records.mjs';
import { readOwnedRecord } from './owned-record.mjs';
import { stateFolderRefusal } from './state-folder.mjs';
import { readViews, unlessTheViewsCannotBeRead } from './view-reads.mjs';

/** Each member's wake record on the local board (`wake-record.mjs`), kept in its state folder as `own-records.mjs` says. */
const WAKE_RECORDS = ownRecords({ place: 'wakes', what: 'wake record', empty: EMPTY_WAKE_RECORD, parse: parseWakeRecord, serialise: serialiseWakeRecord });

/** The member's wake record and its version, as `read` of `ownRecords` gives them. */
export const readWakeRecord = WAKE_RECORDS.read;

/** Commits a wake record as the version after the one it was changed from, as `commit` of `ownRecords` does. */
export const commitWakeRecord = WAKE_RECORDS.commit;

/**
 * Changes the member's wake record and commits it whole, as `change` of `ownRecords` does. It waits on
 * no view: while the views cannot be read, as where the forwarder is making them again, the record keeps
 * the ids of messages that are no longer unread until a later change drops them. A run is given only
 * messages the views show unread, so an id kept hands nothing over and holds nothing back.
 *
 * @param {(record: object, noLongerUnread: Set<string>) => object | undefined} change the record changed, given
 *   the ids it holds the views show no longer unread, none where they cannot be read; undefined refuses the change
 * @returns {Promise<boolean>} whether the record is as the change makes it
 */
export async function changeWakeRecord(folder, member, change, timing) {
  const changed = await WAKE_RECORDS.change(folder, member, async (record) => change(record, await unlessTheViewsCannotBeRead(() => noLongerUnreadAmong(folder, member, handedIds(record)), new Set())), timing);
  return changed !== undefined;
}

/**
 * The ids among `ids` of messages the views show no longer unread (`isUnread`). An id the member's head
 * lists unread still is, so only the others are looked up: a member handed thousands of unread messages
 * reads one head, not thousands of messages.
 */
async function noLongerUnreadAmong(folder, member, ids) {
  return readViews(folder, async (views) => {
    const listedUnread = new Set((await views.head(member)).unread);
    const noLongerUnread = new Set();
    for (const id of ids.filter((each) => !listedUnread.has(each))) {
      const message = await views.message(BoardId.parse(id), ['post', ...KINDS_ENDING_UNREAD]);
      if (!isUnread(message.facts())) noLongerUnread.add(id);
    }
    return noLongerUnread;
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
