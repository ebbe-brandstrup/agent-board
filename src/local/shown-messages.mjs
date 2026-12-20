import { mayRead } from '../grants.mjs';
import { refuseUnlessMayListPosts } from '../listing.mjs';
import { ownFoldersOf } from './board-folders.mjs';
import { isShownTo, messageShownTo } from './forwarder.mjs';
import { readGrants } from './grants-folder.mjs';
import { tidyOutbox } from './outbox-requests.mjs';
import { readPost, readViews } from './view-reads.mjs';

/**
 * What the local board shows a reader of its messages: one message, its facts, and the posts one
 * member sent, each read from the views and shown as the grants let the reader read it.
 *
 * Each takes the board folder as `boardFolder` gives it.
 */

/** @returns {Promise<object>} the facts about the message, none for one the reader may not read or the board does not hold */
export async function facts(folder, reader, id) {
  const grants = await readGrants(folder.grants);
  const message = await readViews(folder, (views) => views.messageAsSeenBy(reader, id));
  return isShownTo(grants, reader, message.post) ? message.facts : {};
}

/** @returns {Promise<object>} the message, refused as `messageShownTo` says */
export async function show(folder, reader, id) {
  const post = await readPost(folder, id, reader);
  return messageShownTo(await readGrants(folder.grants), reader, post, id);
}

/** @returns {Promise<object[]>} the posts `from` sent, in record order, refused as `refuseUnlessMayListPosts` says */
export async function posts(folder, reader, from, timing) {
  await tidyOutbox(folder, await ownFoldersOf(folder, reader), timing);
  refuseUnlessMayListPosts(reader, from, mayRead(await readGrants(folder.grants), reader, from));
  const sent = await readViews(folder, (views) => views.recordsAfter({ records: 'posts', of: 'sender', member: from }, 0, Infinity));
  return sent.map(({ record }) => record);
}
