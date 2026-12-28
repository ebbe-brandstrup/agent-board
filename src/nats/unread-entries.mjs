import { KINDS_ENDING_UNREAD } from '../outcomes.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { BUCKETS, STREAM } from './layout.mjs';
import { isHeldAt } from './messages.mjs';
import { headerOf } from './stored-messages.mjs';
import { isLive } from './stream-views.mjs';
import { SUBJECTS } from './subjects.mjs';
import { addressOrUndefined } from './unread-walk.mjs';

/** What the subject of every entry in the `unread` bucket begins with, before its key. */
export const UNREAD_PREFIX = `$KV.${BUCKETS.unread}.`;
/** The header the server gives what it copies from another stream, beginning with that stream's name and the message's place in it. */
const COPIED_FROM = 'Nats-Stream-Source';

/**
 * The posts to a member the server has not copied into the `unread` bucket yet, without their text. The server
 * copies a post after the board holds it, and after a restart some time after, so the bucket alone does not say
 * what is unread. It copies the board's posts in order, so those not copied stand after the last one that
 * was, which the member's own entries say: a look leaves the newest of them in the bucket (`lookWalk`). Where
 * the bucket holds none of the member's, as where every message was returned, each post to it is given.
 *
 * @param {object} client
 * @param {object[]} entries every one of the member's entries, as a listing of the bucket made before this gives them
 * @param {string} posts the filter of the posts to the member
 * @returns {Promise<object[]>} the posts in the board's order; any of them may be no longer unread
 */
export function postsNotCopiedYet(client, entries, posts) {
  return client.list(STREAM, posts, { after: lastCopied(entries), headersOnly: true });
}

/** The place on the board of the last post `entries` hold a copy of; 0 where they hold none the server copied. */
function lastCopied(entries) {
  return entries.reduce((last, entry) => Math.max(last, placeCopiedFrom(entry)), 0);
}

function placeCopiedFrom(entry) {
  const [stream, place] = headerOf(entry, COPIED_FROM)?.split(' ') ?? [];
  return stream === STREAM && /^\d+$/.test(place ?? '') ? Number(place) : 0;
}

/** @returns {Promise<boolean>} whether the message at `address` is no longer unread, each fact that would say so asked for at once */
export async function isNoLongerUnread(client, address) {
  return (await Promise.all(KINDS_ENDING_UNREAD.map((kind) => isHeldAt(client, SUBJECTS.fact(kind, address))))).includes(true);
}

/**
 * The address of the message an entry of the `unread` bucket is of, as its member reads it.
 *
 * @param {{ subject: string }} entry as a listing of the bucket gives it
 * @returns {object | undefined} undefined for an entry that marks its key removed, or whose key names no message
 */
export function waitingAddressOf(entry) {
  return isLive(entry) ? addressOrUndefined(entry.subject.slice(UNREAD_PREFIX.length)) : undefined;
}

/**
 * The message an entry of the `unread` bucket is of, as a forwarder reads it: from the entry's key alone.
 *
 * @param {{ subject: string }} entry
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault told of an entry whose key names no message
 * @returns {{ id: import('../ids.mjs').BoardId, to: import('../member-id.mjs').MemberId, address: object } | undefined}
 *   undefined for such an entry
 */
export function messageOfEntry({ subject }, sayFault) {
  const address = addressOrUndefined(subject.slice(UNREAD_PREFIX.length));
  if (address !== undefined) return { id: address.id, to: address.to, address };
  sayFault(subject, new BoardRefusal('bad-record', 'its key names no message'));
  return undefined;
}
