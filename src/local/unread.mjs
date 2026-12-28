import { BoardId } from '../ids.mjs';
import { handedItem, readOrStandIn } from '../unreadable.mjs';
import { handedTo } from '../wake-record.mjs';
import { definedMembersFolders } from './board-folders.mjs';
import { firstFound } from './board-waits.mjs';
import { readViews, unlessTheViewsCannotBeRead } from './view-reads.mjs';
import { readWakeRecord } from './wake-records.mjs';

/**
 * Waits for the oldest post to the member that its head lists unread, that was not handed
 * to `run`, a session's current run as the harness process `holder` holds it (`{ session, holder, heldElsewhereFrom }`),
 * nor to another conversation of that process (`handedTo`), and is not in `except`. The head is read before the wake record,
 * so a message that left the unread and was dropped from the wake record between the two can be given
 * here; the receiver's look at its facts once its wake is committed is what keeps it out of the wake.
 * One the board holds and cannot read is given as its stand-in, in its turn. Refused
 * `not-granted` for a member the grants do not define, as `unreadCount` is (`definedMembersFolders`).
 *
 * @param {import('./board-waits.mjs').Waiting} waiting
 * @returns {Promise<object | undefined>} undefined where none came by `timeout` or the command's deadline
 */
export async function nextUnread(folder, member, run, timeout, except, waiting) {
  const own = await definedMembersFolders(folder, member);
  const post = await firstFound(() => firstWaiting(folder, own, run, except), timeout, waiting);
  return post === undefined ? undefined : handedItem(post);
}

/**
 * It waits for no view: a receiver asks it between finding a message and committing its wake, where it still
 * renews its lease and heeds its stop, and the look it makes next waits for the views as every look does.
 *
 * @returns {Promise<number | undefined>} how many unread messages `nextUnread` would give the run now, one after another;
 *   undefined where a view it reads is lost or damaged, as while the forwarder makes them again
 */
export async function unreadCount(folder, member, run) {
  const own = await definedMembersFolders(folder, member);
  return unlessTheViewsCannotBeRead(() => readViews(folder, async (views) => (await waitingFor(views, own, run, new Set())).length), undefined);
}

/** The oldest unread post to the member that the run was not handed and `except` does not name; undefined for none. */
async function firstWaiting(folder, own, run, except) {
  return readViews(folder, async (views) => {
    const [next] = await waitingFor(views, own, run, except);
    return next === undefined ? undefined : postOrStandIn(views, BoardId.parse(next));
  });
}

/** The post `id` of the member's, or its stand-in where the record holds it and cannot be read; undefined where the views link none. */
export async function postOrStandIn(views, id) {
  const message = await views.message(id, ['post']);
  return readOrStandIn(id, message.post);
}

/**
 * The ids of the unread posts to the member, as of the views' mark, oldest first, that the run was not
 * handed and `except` does not name.
 *
 * @param {{ session: import('../session-id.mjs').SessionId, holder?: object, heldElsewhereFrom?: number }} run the session's run, as the harness process `holder` holds it
 */
async function waitingFor(views, own, { session, holder, heldElsewhereFrom }, except) {
  const { unread } = await views.head(own.member);
  const handed = handedTo((await readWakeRecord(own)).record, session, holder, heldElsewhereFrom);
  return unread.filter((id) => !handed.has(id) && !except.has(id));
}
