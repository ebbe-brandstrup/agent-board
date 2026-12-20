import { BoardId } from '../ids.mjs';
import { handedMessage } from '../records.mjs';
import { handedTo } from '../wake-record.mjs';
import { ownFoldersOf } from './board-folders.mjs';
import { firstFound } from './board-waits.mjs';
import { readViews } from './view-reads.mjs';
import { readWakeRecord } from './wake-records.mjs';

/**
 * Waits for the oldest post to the member whose read its head does not show, that was not handed
 * to the current run of `session` and is not in `except`. The head is read before the wake record,
 * so a message read and dropped from the wake record between the two can be given here; the
 * receiver's check of the read once its wake is committed is what keeps it from a run that has read
 * it.
 *
 * @param {import('./board-waits.mjs').Waiting} waiting
 * @returns {Promise<object | undefined>} undefined where none came by `timeout` or the command's deadline
 */
export async function nextUnread(folder, member, session, timeout, except, waiting) {
  const own = await ownFoldersOf(folder, member);
  const post = await firstFound(() => firstWaiting(folder, own, session, except), timeout, waiting);
  return post === undefined ? undefined : handedMessage(post);
}

/** @returns {Promise<number>} how many unread messages `nextUnread` would give `session`'s run now, one after another */
export async function unreadCount(folder, member, session) {
  const own = await ownFoldersOf(folder, member);
  return readViews(folder, async (views) => (await waitingFor(views, own, session, new Set())).length);
}

/** The oldest unread post to the member that the run of `session` was not handed and `except` does not name; undefined for none. */
async function firstWaiting(folder, own, session, except) {
  return readViews(folder, async (views) => {
    const [next] = await waitingFor(views, own, session, except);
    return next === undefined ? undefined : (await views.message(BoardId.parse(next), ['post'])).post;
  });
}

/** The ids of the unread posts to the member, as of the views' mark, oldest first, that the run of `session` was not handed and `except` does not name. */
async function waitingFor(views, own, session, except) {
  const { unread } = await views.head(own.member);
  const handed = handedTo((await readWakeRecord(own)).record, session);
  return unread.filter((id) => !handed.has(id) && !except.has(id));
}
