import { inboxGroups, inboxShown } from '../inbox.mjs';
import { refuseUnlessMayListInbox } from '../listing.mjs';
import { BUCKETS, STREAM } from './layout.mjs';
import { messageAt } from './messages.mjs';
import { inboxFilters } from './permissions.mjs';
import { isLive } from './stream-views.mjs';
import { addressOrUndefined } from './unread-walk.mjs';

/** What a member refused an inbox does where the grants tables give it: its credential carries the grants it was issued under. */
const TAKES_A_NEW_CREDENTIAL = "this credential was issued without it, so where the grants tables give it, issue the member's credential again with `board issue`, start a keeper on it with `board keep`, and give the command that keeper's socket in BOARD_KEEPER, or start the session again under it";

const UNREAD_PREFIX = `$KV.${BUCKETS.unread}.`;
const POST_PREFIX = 'board.post.';

/**
 * The messages to a member, from the NATS board's record: first where they are and how large, without
 * their text, and then each at its address, a group of bounded size at a time (`inboxGroups`), since
 * the server closes a connection it has too much waiting for. A message's unread entry may be left
 * behind once it is read or returned, so the unread are told from their facts.
 *
 * @param {object} client the reader's client, with its `member` and `permissions`
 * @param {import('../member-id.mjs').MemberId} whose
 * @param {{ unread: boolean }} asked
 * @returns {Promise<import('../inbox.mjs').InboxItem[]>} oldest first
 * @throws {import('../refusal.mjs').BoardRefusal} as `refuseUnlessMayListInbox` says, where the credential
 *   lacks what reading the inbox takes (`inboxFilters`)
 */
export async function inbox(client, whose, { unread }) {
  const filters = inboxFilters(client.permissions, client.member, whose);
  refuseUnlessMayListInbox(client.member, whose, filters !== undefined, TAKES_A_NEW_CREDENTIAL);
  const messages = [];
  for (const group of inboxGroups(await (unread ? unreadListed(client, filters) : allListed(client, filters)))) {
    messages.push(...await Promise.all(group.map(({ address }) => messageAt(client, address))));
  }
  return inboxShown(messages.filter((message) => message !== undefined), { unread });
}

async function unreadListed(client, { unread }) {
  const entries = await client.list(`KV_${BUCKETS.unread}`, unread, { lastPerSubject: true, headersOnly: true });
  return placesOf(entries.filter(isLive), UNREAD_PREFIX);
}

async function allListed(client, { posts }) {
  return placesOf(await client.list(STREAM, posts, { headersOnly: true }), POST_PREFIX);
}

/** The address and size of each message listed whose subject, past `prefix`, names one. */
function placesOf(listed, prefix) {
  return listed.map(({ subject, size }) => ({ address: addressOrUndefined(subject.slice(prefix.length)), bytes: size })).filter(({ address }) => address !== undefined);
}
