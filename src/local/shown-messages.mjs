import { mayRead } from '../grants.mjs';
import { refuseUnlessMayListPosts } from '../listing.mjs';
import { factsAnswered } from '../unreadable.mjs';
import { definedMembersFolders } from './board-folders.mjs';
import { isShownTo, messageShownTo } from './forwarder.mjs';
import { readGrants } from './grants-folder.mjs';
import { tidyOutbox } from './outbox-requests.mjs';
import { readMessage, readViews } from './view-reads.mjs';

/**
 * What the local board shows a reader of its messages: one message, its facts, and the posts one
 * member sent, each read from the views and shown as the grants let the reader read it.
 *
 * Each takes the board folder as `boardFolder` gives it.
 */

/**
 * @returns {Promise<object>} the facts about the message, none for one the reader may not read or the board does not hold
 * @throws {import('../refusal.mjs').BoardRefusal} `bad-record` where the reader may read it and one of them cannot be read
 */
export async function facts(folder, reader, id) {
  const grants = await readGrants(folder.grants);
  const message = await readViews(folder, (views) => views.messageAsSeenBy(reader, id));
  return isShownTo(grants, reader, message.address) ? factsAnswered(message.facts(), message.log()) : {};
}

/** @returns {Promise<object>} the message, refused as `messageShownTo` says, and `bad-record` where the reader may read it and it cannot be read */
export async function show(folder, reader, id) {
  return (await messageShown(folder, reader, id)).post();
}

/** The message as `readMessage` gives it, refused as `messageShownTo` says. */
async function messageShown(folder, reader, id) {
  const message = await readMessage(folder, id, reader);
  messageShownTo(await readGrants(folder.grants), reader, message.address, id);
  return message;
}

/**
 * @returns {Promise<object[]>} the posts `from` sent, or those of them recorded after the message `after`, in record order, one
 *   that cannot be read as its stand-in, refused as `definedMembersFolders` and `refuseUnlessMayListPosts` say, and as `show` for `after`
 */
export async function posts(folder, reader, from, { after } = {}, timing) {
  await tidyOutbox(folder, await definedMembersFolders(folder, reader), timing);
  refuseUnlessMayListPosts(reader, from, mayRead(await readGrants(folder.grants), reader, from));
  const place = after === undefined ? 0 : (await messageShown(folder, reader, after)).place();
  const sent = await readViews(folder, (views) => views.recordsAfter({ records: 'posts', of: 'sender', member: from }, place, Infinity));
  return sent.map(({ record }) => record);
}
