import { mayPostAny, mayRead, mayReadInbox, refuseUnlessDefined } from '../grants.mjs';
import { MemberId } from '../member-id.mjs';
import { BUCKETS, REQUESTS, SLOTS, STREAM, THREADS } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

const API = '$JS.API';
const DIRECT = `${API}.DIRECT.GET.${STREAM}.`;

/**
 * The grants as one NATS user's permissions: what the server lets a member's credential publish and
 * subscribe to, closed by default.
 *
 * - **It writes only requests**, to its own slots, each named, and its own keys: its record, wake
 *   record, turn record and unread entries. Every record of the board is the forwarder's to write.
 * - **It reads under its grants**, by direct get by subject: the records of messages to it and to each
 *   member whose inbox it may read, and of messages from itself and from each member it may read; the
 *   refusals of its own requests; the list of whom it may address, published for it alone; which members
 *   are retired and to whom; and the forwarders' records. It may not ask for a stream's or a
 *   consumer's information beyond its own consumers', so it learns no subject, id or entry beyond
 *   those. The stream sequences the server reports with what it reads and writes still show how much
 *   the board holds and when it grew, which the owner accepts (TECH_DEBT).
 * - **It lists** the posts from itself and from each member it may read, and the posts and the unread
 *   entries of its own inbox and of each it may read; a member whose grants let it post to no one, as
 *   a recorder's do, lists the facts it may get as well, and gets the board's first record, which the
 *   board's `records` reads. Each listing permission names one view and one filter, so carrying the
 *   facts' only for that member keeps every other reader's credential shorter.
 * - **It reads and lists its own entries of threads**, published for it alone, and lists which posts
 *   to it and from it were ever in a thread, whatever the thread, which tells it of no post but its
 *   own.
 * - Its **listener** is the one durable consumer named for it (`SUBJECTS.listener`), on the posts to
 *   it, and its listings and follows use the consumers named for it (`SUBJECTS.views`), each on a
 *   filter it may read; no other member's permissions admit any of those names, so none is secret.
 *   It may get by subject only what it may read; a wildcard in its grants admits only its own
 *   subjects or those its grants let it read.
 * - Replies and deliveries reach it under its own prefix only.
 *
 * @param {import('../grants.mjs').Grants} grants
 * @param {MemberId} member
 * @returns {{ pub: { allow: string[] }, sub: { allow: string[] } }}
 * @throws {BoardRefusal} `not-granted` for a member the grants do not define
 */
export function permissionsFor(grants, member) {
  refuseUnlessDefined(grants, member);
  const key = SUBJECTS.memberKey(member);
  const sources = sourcesRead(grants, member);
  const inboxes = inboxesRead(grants, member);
  const posts = [...inboxes.map(SUBJECTS.postsTo), ...sources.map(SUBJECTS.postsFrom)];
  const facts = [...inboxes.map(SUBJECTS.factsTo), ...sources.map(SUBJECTS.factsFrom)];
  const listener = SUBJECTS.listener(member);
  const views = SUBJECTS.views(member);
  const ownUnread = unreadIn(member);
  const readsRecords = !mayPostAny(grants, member);
  const listed = readsRecords ? [...posts, ...facts] : posts;
  const ofThreads = SUBJECTS.threadEntriesOf(member);
  const threadIndexes = [...inboxes.map((whose) => SUBJECTS.toMemberInThread('*', whose)), ...sources.map((from) => SUBJECTS.fromMemberInThread('*', from))];
  const listings = [
    ...[...listed, ...threadIndexes].map((filter) => [STREAM, filter]),
    [THREADS, ofThreads],
    ...inboxes.map((whose) => [`KV_${BUCKETS.unread}`, unreadIn(whose)]),
    [`KV_${BUCKETS.presence}`, `$KV.${BUCKETS.presence}.${key}`],
    [`KV_${BUCKETS.wakes}`, `$KV.${BUCKETS.wakes}.${key}`],
    [`KV_${BUCKETS.turns}`, `$KV.${BUCKETS.turns}.${key}`],
  ];
  const allow = [
    ...Array.from({ length: SLOTS }, (_, slot) => SUBJECTS.request(member, slot)),
    `$KV.${BUCKETS.presence}.${key}`,
    `$KV.${BUCKETS.wakes}.${key}`,
    `$KV.${BUCKETS.turns}.${key}`,
    ownUnread,
    ...[...posts, ...facts, SUBJECTS.refusalsOf(member), SUBJECTS.doneOf(member), ...(readsRecords ? [SUBJECTS.form] : [])].map((filter) => `${DIRECT}${filter}`),
    ...listings.flatMap(([stream, filter]) => views.map((view) => creating(stream, view, filter))),
    ...[...new Set(listings.map(([stream]) => stream))].flatMap((stream) => views.flatMap((view) => [`${API}.CONSUMER.INFO.${stream}.${view}`, `${API}.CONSUMER.DELETE.${stream}.${view}`])),
    creating(STREAM, listener, SUBJECTS.postsTo(member)),
    `${API}.CONSUMER.MSG.NEXT.${STREAM}.${listener}`,
    `$JS.ACK.${STREAM}.${listener}.>`,
    `${API}.DIRECT.GET.${REQUESTS}.${SUBJECTS.requestsOf(member)}`,
    `${API}.DIRECT.GET.${THREADS}.${ofThreads}`,
    `${API}.DIRECT.GET.${THREADS}.${SUBJECTS.threadsFollowed}`,
    `${API}.DIRECT.GET.KV_${BUCKETS.presence}.>`,
    `${API}.DIRECT.GET.KV_${BUCKETS.forwarders}`,
    `${API}.DIRECT.GET.KV_${BUCKETS.unread}.${ownUnread}`,
    `${API}.DIRECT.GET.KV_${BUCKETS.addressable}.$KV.${BUCKETS.addressable}.${key}`,
    `${API}.DIRECT.GET.KV_${BUCKETS.retired}.>`,
  ];
  return { pub: { allow }, sub: { allow: [`${SUBJECTS.inboxPrefix(member)}.>`] } };
}

/** The permission to make the consumer `name` on `filter` in `stream`. */
function creating(stream, name, filter) {
  return `${API}.CONSUMER.CREATE.${stream}.${name}.${filter}`;
}

/** The filter of a member's unread entries, as the bucket's stream has them. */
function unreadIn(member) {
  return `$KV.${BUCKETS.unread}.${SUBJECTS.unreadOf(member)}`;
}

/** The members whose sent messages a member may read, itself among them. */
function sourcesRead(grants, member) {
  return definedMembers(grants).filter((from) => mayRead(grants, member, from));
}

/** The members whose inboxes a member may read, itself first, so a message to it is found as its own. */
function inboxesRead(grants, member) {
  return [member, ...definedMembers(grants).filter((whose) => !whose.equals(member) && mayReadInbox(grants, member, whose))];
}

function definedMembers(grants) {
  return [...grants.members.keys()].map((id) => MemberId.parse(id));
}

/**
 * Every filter of posts the grants let a member read, which are those its credential may get by
 * subject (`postFilters`) where it was issued under them.
 *
 * @param {import('../grants.mjs').Grants} grants
 * @param {MemberId} member
 * @returns {string[]} the posts to it alone, for a member the grants do not define
 */
export function postFiltersUnder(grants, member) {
  return [...inboxesRead(grants, member).map(SUBJECTS.postsTo), ...sourcesRead(grants, member).map(SUBJECTS.postsFrom)];
}

/**
 * The permissions of a forwarder, the installation's writer of the board: it reads every request and
 * removes each once decided, reads and writes the board's record, from its leader where a message's
 * place or a write just refused is asked about, keeps its own record in `forwarders`, publishes in
 * `addressable` whom each member may address, in `retired` each retired member's successor and in `THREADS`
 * each member's entries of threads, and reads which members the installation issued credentials to in
 * `issued`. To decide which messages no session was in reach to read, it reads the entries in `unread`, those left behind by a message no longer unread among
 * them, and each member's record in `presence` and wake record in `wakes`. To return a retired member's
 * messages it lists the entries of several members at once in `unread`, and removes each once its return or
 * a read is held. It makes no stream, and writes no other key of a member's.
 *
 * @returns {{ pub: { allow: string[] }, sub: { allow: string[] } }}
 */
export function forwarderPermissions() {
  return {
    pub: {
      allow: [
        'board.>',
        'thread.>',
        `$KV.${BUCKETS.forwarders}.>`,
        `$KV.${BUCKETS.addressable}.>`,
        `$KV.${BUCKETS.retired}.>`,
        `$KV.${BUCKETS.unread}.>`,
        `${API}.CONSUMER.CREATE.KV_${BUCKETS.unread}`,
        ...['INFO', 'DELETE'].map((verb) => `${API}.CONSUMER.${verb}.KV_${BUCKETS.unread}.*`),
        `${API}.STREAM.INFO.${STREAM}`,
        `${API}.DIRECT.GET.${STREAM}`,
        `${API}.DIRECT.GET.${STREAM}.>`,
        `${API}.DIRECT.GET.${THREADS}`,
        `${API}.DIRECT.GET.${THREADS}.>`,
        `${API}.STREAM.MSG.DELETE.${REQUESTS}`,
        `${API}.STREAM.MSG.DELETE.${THREADS}`,
        ...[STREAM, REQUESTS, `KV_${BUCKETS.issued}`, `KV_${BUCKETS.unread}`, `KV_${BUCKETS.wakes}`, `KV_${BUCKETS.addressable}`, `KV_${BUCKETS.retired}`].map((stream) => `${API}.STREAM.MSG.GET.${stream}`),
        `${API}.DIRECT.GET.KV_${BUCKETS.presence}.>`,
        `${API}.DIRECT.GET.KV_${BUCKETS.forwarders}`,
        `${API}.DIRECT.GET.KV_${BUCKETS.forwarders}.>`,
      ],
    },
    sub: { allow: ['_INBOX.>'] },
  };
}

/**
 * The permissions of the installation's own doors, `board issue` and `board revoke`: the record of
 * the user keys issued to each member, whose turn it is to revoke, and nothing of the board's.
 *
 * @returns {{ pub: { allow: string[] }, sub: { allow: string[] } }}
 */
export function installationPermissions() {
  return {
    pub: {
      allow: [`$KV.${BUCKETS.issued}.>`, `${API}.DIRECT.GET.KV_${BUCKETS.issued}.>`, ...['CREATE', 'INFO', 'DELETE'].map((verb) => `${API}.CONSUMER.${verb}.KV_${BUCKETS.issued}.>`)],
    },
    sub: { allow: ['_INBOX.>'] },
  };
}

/**
 * Whether the grants a credential was issued under let its member post to any member, read back from
 * what `permissionsFor` wrote: only a member that posts nothing may list the facts about its own
 * messages by their sender.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @param {MemberId} member
 * @returns {boolean}
 */
export function mayPostUnder(permissions, member) {
  return !mayList(permissions, member, STREAM, SUBJECTS.factsFrom(member));
}

/**
 * Every filter of posts a credential with these permissions may get by subject: those to it and
 * to each member whose inbox it may read, and those from each member it may read.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @returns {string[]}
 */
export function postFilters(permissions) {
  return gettable(permissions, 'board.post.');
}

/**
 * Every filter of facts a credential with these permissions may get by subject: those about
 * messages to it and to each member whose inbox it may read, and about messages from each member it
 * may read.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @returns {string[]}
 */
export function factFilters(permissions) {
  return gettable(permissions, 'board.fact.');
}

/**
 * The filters one member's inbox is read by, where a credential with these permissions carries what
 * that takes: to get and list its posts, to get their facts and to list its unread entries.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @param {MemberId} reader the member the credential was issued to
 * @param {MemberId} whose the member whose inbox it is, the reader's own included
 * @returns {{ posts: string, unread: string } | undefined} `posts` in the board's record, `unread` in the
 *   unread bucket's stream; undefined where the credential lacks any of the permissions, as one issued
 *   before its member was granted the inbox does
 */
export function inboxFilters(permissions, reader, whose) {
  const [posts, facts, unread] = [SUBJECTS.postsTo(whose), SUBJECTS.factsTo(whose), unreadIn(whose)];
  const carries = postFilters(permissions).includes(posts) && factFilters(permissions).includes(facts)
    && mayList(permissions, reader, STREAM, posts) && mayList(permissions, reader, `KV_${BUCKETS.unread}`, unread);
  return carries ? { posts, unread } : undefined;
}

/**
 * Whether a credential with these permissions may be shown a message at `address`, matching
 * `mayShow`: its recipient's inbox or its sender's posts are among `postFilters(permissions)`.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @param {{ from?: MemberId, to?: MemberId } | undefined} address
 * @returns {boolean}
 */
export function mayShowUnder(permissions, address) {
  if (address === undefined) return false;
  const filters = postFilters(permissions);
  return (address.to !== undefined && filters.includes(SUBJECTS.postsTo(address.to)))
    || (address.from !== undefined && filters.includes(SUBJECTS.postsFrom(address.from)));
}

/**
 * The directional thread-index filters in `STREAM` that `permissions` allows for `thread`,
 * optionally narrowed to `participants` (always deduplicated).
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @param {import('../ids.mjs').BoardId | string} thread
 * @param {Iterable<MemberId>} [participants]
 * @returns {string[]}
 */
export function threadIndexFilters(permissions, thread, participants) {
  const prefix = `${API}.CONSUMER.CREATE.${STREAM}.`;
  const permitted = new Set();
  for (const subject of permissions.pub.allow) {
    if (!subject.startsWith(prefix)) continue;
    const afterView = subject.slice(prefix.length);
    const dot = afterView.indexOf('.');
    if (dot === -1) continue;
    const filter = afterView.slice(dot + 1);
    if (filter.startsWith('board.thread.*.')) permitted.add(`board.thread.${thread}.${filter.slice('board.thread.*.'.length)}`);
  }
  if (participants === undefined) return [...permitted];
  const wanted = new Set();
  for (const member of participants) {
    for (const filter of [SUBJECTS.toMemberInThread(thread, member), SUBJECTS.fromMemberInThread(thread, member)]) {
      if (permitted.has(filter)) wanted.add(filter);
    }
  }
  return [...wanted];
}

/** Whether a reader's credential lets it list `filter` in `stream` under every one of its views, as a listing may use any. */
function mayList({ pub }, reader, stream, filter) {
  return SUBJECTS.views(reader).every((view) => pub.allow.includes(creating(stream, view, filter)));
}

function gettable(permissions, prefix) {
  return permissions.pub.allow.filter((subject) => subject.startsWith(`${DIRECT}${prefix}`)).map((subject) => subject.slice(DIRECT.length));
}
