import { inboxGroups, inboxShown } from '../inbox.mjs';
import { A_GRANT_TAKES_A_NEW_CREDENTIAL, refuseUnlessMayListInbox } from '../listing.mjs';
import { BUCKETS, STREAM } from './layout.mjs';
import { messageAt, namedBy } from './messages.mjs';
import { sideBySide } from './pass-steps.mjs';
import { inboxFilters } from './permissions.mjs';
import { isNoLongerUnread, postsNotCopiedYet, waitingAddressOf } from './unread-entries.mjs';

/**
 * The messages to a member, from the NATS board's record: first where they are and how large, without
 * their text, and then each at its address, a group of bounded size at a time (`inboxGroups`), since
 * the server closes a connection it has too much waiting for. The unread alone are listed by the member's
 * unread entries and the posts the server has not copied among those yet (`postsNotCopiedYet`), so their cost
 * follows those and not the member's history. A message's entry may be left
 * behind once it is read or returned, so which are unread is told from their facts. An entry or a post
 * whose subject names no message is left out, and so is an entry whose post the board does not hold,
 * as a look at the unread passes over both.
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
  refuseUnlessMayListInbox(client.member, whose, filters !== undefined, A_GRANT_TAKES_A_NEW_CREDENTIAL);
  const messages = [];
  for (const group of inboxGroups(await (unread ? unreadPlaces(client, filters) : allPlaces(client, filters)))) {
    messages.push(...await Promise.all(group.map(({ address }) => messageAt(client, address))));
  }
  return inboxShown(messages, { unread });
}

async function unreadPlaces(client, { unread, posts }) {
  const entries = await client.list(`KV_${BUCKETS.unread}`, unread, { lastPerSubject: true, headersOnly: true });
  const copied = placesOf(entries, waitingAddressOf);
  const notCopiedYet = placesOf(await postsNotCopiedYet(client, entries, posts), postAddressOf);
  return [...copied, ...await stillUnread(client, notCopiedYet)];
}

/** Those of `places` whose message is unread, told without its text, as there may be as many as the member was ever sent. */
async function stillUnread(client, places) {
  const ended = await sideBySide(places, ({ address }) => isNoLongerUnread(client, address), async () => {});
  return places.filter((_, index) => !ended[index]);
}

async function allPlaces(client, { posts }) {
  return placesOf(await client.list(STREAM, posts, { headersOnly: true }), postAddressOf);
}

const postAddressOf = ({ subject }) => namedBy(subject);

/**
 * Which messages to read out, from what was listed without its text.
 *
 * @template {{ size: number }} T
 * @param {T[]} listed
 * @param {(one: T) => object | undefined} addressOf the address of the message one is of, undefined for one that is of none
 * @returns {{ address: object, bytes: number }[]} the address and size of each that is of a message, in the order listed
 */
export function placesOf(listed, addressOf) {
  return listed.map((one) => ({ address: addressOf(one), bytes: one.size })).filter(({ address }) => address !== undefined);
}
