import { MAX_OUTBOX_ENTRIES, MAX_REQUEST_BYTES } from '../forwarder/requests.mjs';

/**
 * What a NATS installation of the board holds: two streams and five key-value buckets.
 *
 * - `BOARD`, over `board.>`: the board's record, which only forwarders write (`subjects.mjs` names
 *   its subjects). It keeps every record with no age limit and takes one message per subject,
 *   refusing a second, so each record is written once at the subject its identity gives it. Its
 *   first record names the form the rest are in (`BOARD_FORM`), written once everything else here is
 *   made. A decision's records are written in one atomic batch, so a decision is held whole or not at
 *   all, and a second forwarder's batch for the same decision is refused whole.
 * - `REQUESTS`, over `req.>`: members' requests, one per slot, a second refused, so a member has at
 *   most `MAX_OUTBOX_ENTRIES` waiting; a forwarder removes each once the board holds its outcome.
 * - `presence`: each member's record (`member-record.mjs`), its receiver included, under its key,
 *   written against the revision it was read at, so a write made on an older revision is refused;
 *   read by any member directly, and by the member itself also through the stream's leader, so its
 *   read after a write sees that write or a later one.
 * - `unread`: one entry per post, which the server copies from `BOARD` itself, keyed by the post's
 *   address; a member's receivers remove an entry once its read is held.
 * - `wakes`: each member's wake record (`wake-record.mjs`) under its key, committed whole against
 *   the revision it was changed from, so a change made on an older revision is refused; read through
 *   the stream's leader, never a replica, so a read after a commit sees it.
 * - `forwarders`: each running forwarder's record, `{ holder, until }`, under its holder.
 * - `issued`: the user keys the installation issued to each member, which the installation reads and
 *   writes, and a forwarder reads to learn whom credentials were issued to; and, under a key no member
 *   has, whose turn it is to revoke (`revocation-turn.mjs`).
 *
 * Removing a key leaves a marker that lapses after `MARKER_TTL`, so a bucket lists only what it
 * holds, never what it once held.
 */
export const STREAM = 'BOARD';
export const REQUESTS = 'REQUESTS';
/**
 * The form the board's records are in, which a board names in its first record once it is whole, and
 * a forwarder checks before it serves (`form.mjs`). A change after which a build does not read records
 * written before it, or needs of a board what one made before it lacks, changes this value, and
 * nothing else is needed for such a board to be refused.
 */
export const BOARD_FORM = '1';
export const BUCKETS = Object.freeze({ presence: 'presence', unread: 'unread', wakes: 'wakes', forwarders: 'forwarders', issued: 'issued' });
export const MARKER_TTL = '1s';
/** The header a request's message carries its name in, as the local board names a request's file. */
export const REQUEST_NAME_HEADER = 'Board-Request';
/** How many requests a member may have waiting: its slots. */
export const SLOTS = MAX_OUTBOX_ENTRIES;
/** The room a request's message has for its headers beside its text. */
const HEADER_ROOM_BYTES = 1024;
/** The most a request's message holds: its text, the longest a request's JSON is, and its headers. */
export const MAX_REQUEST_MESSAGE_BYTES = MAX_REQUEST_BYTES + HEADER_ROOM_BYTES;
/** The most a NATS installation must take in one message: a request of the largest text, or the post it becomes. */
export const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
/**
 * The longest protocol line a NATS installation must take (its `max_control_line`). A member's
 * connection sends its credential's JWT on one line, and the JWT carries the member's grants.
 */
export const MAX_CONTROL_LINE_BYTES = 64 * 1024;
/** The longest credential JWT the issuer mints: the protocol line, less room for the rest of a connection's first line. */
export const MAX_CREDENTIAL_BYTES = MAX_CONTROL_LINE_BYTES - 4 * 1024;

/** @returns {object[]} the configuration of the two streams, as JetStream takes it */
export function streams() {
  const once = { max_age: 0, max_msgs_per_subject: 1, discard: 'new', discard_new_per_subject: true, allow_direct: true, storage: 'file' };
  return [
    { ...once, name: STREAM, subjects: ['board.>'], allow_atomic: true, deny_delete: true, deny_purge: true, max_msg_size: MAX_PAYLOAD_BYTES },
    { ...once, name: REQUESTS, subjects: ['req.>'], max_msg_size: MAX_REQUEST_MESSAGE_BYTES },
  ];
}

/**
 * @returns {Record<string, object>} the options each bucket is made with, as `Kvm.create` takes them;
 *   `unread` then sources the posts (`unreadSources`), which `Kvm.create` cannot be given, since it
 *   rewrites every source as another bucket
 */
export function bucketOptions() {
  return {
    [BUCKETS.presence]: { history: 1, allow_direct: true },
    [BUCKETS.unread]: { history: 1, allow_direct: true, markerTTL: 1000 },
    [BUCKETS.wakes]: { history: 1, allow_direct: false },
    [BUCKETS.forwarders]: { history: 1, allow_direct: true, markerTTL: 1000 },
    [BUCKETS.issued]: { history: 1, allow_direct: true },
  };
}

/** @returns {object[]} the sources of the `unread` bucket's stream: each post of `BOARD`, keyed by its address */
export function unreadSources() {
  return [{ name: STREAM, subject_transforms: [{ src: 'board.post.>', dest: `$KV.${BUCKETS.unread}.>` }] }];
}
