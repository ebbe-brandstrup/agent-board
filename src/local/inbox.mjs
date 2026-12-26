import { mayReadInbox } from '../grants.mjs';
import { BoardId } from '../ids.mjs';
import { inboxShown } from '../inbox.mjs';
import { refuseUnlessMayListInbox } from '../listing.mjs';
import { definedMembersFolders } from './board-folders.mjs';
import { readGrants } from './grants-folder.mjs';
import { tidyOutbox } from './outbox-requests.mjs';
import { readViews } from './view-reads.mjs';

/**
 * The messages to a member, from the local board's published views, read through one mark: the unread
 * ones by the ids the member's head lists, so a message no longer unread is not looked at for them, and
 * all of them by the member's pages of the posts it received.
 *
 * @param {object} folder the board folder, as `boardFolder` gives it
 * @param {import('../member-id.mjs').MemberId} reader
 * @param {import('../member-id.mjs').MemberId} whose
 * @param {{ unread: boolean }} asked
 * @param {import('../timing.mjs').Timing} timing
 * @returns {Promise<import('../inbox.mjs').InboxItem[]>} oldest first
 * @throws {import('../refusal.mjs').BoardRefusal} as `refuseUnlessMayListInbox` says; as `definedMembersFolders`
 *   says for a reader the grants do not define or this user does not run as; `bad-record` where a view of a message is lost
 */
export async function inbox(folder, reader, whose, { unread }, timing) {
  await tidyOutbox(folder, await definedMembersFolders(folder, reader), timing);
  refuseUnlessMayListInbox(reader, whose, mayReadInbox(await readGrants(folder.grants), reader, whose));
  return readViews(folder, async (views) => {
    const ids = unread ? (await views.head(whose)).unread.map((id) => BoardId.parse(id)) : await views.idsReceivedBy(whose);
    const messages = [];
    for (const id of ids) messages.push({ id, ...await views.messageListed(id) });
    return inboxShown(messages, { unread });
  });
}
