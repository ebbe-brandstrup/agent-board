import { mayPost, mayPostAny, mayRead, mayRecord, refuseUnlessDefined } from '../grants.mjs';
import { MemberId } from '../member-id.mjs';
import { BUCKETS, REQUESTS, SLOTS, STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

const API = '$JS.API';
const DIRECT = `${API}.DIRECT.GET.${STREAM}.`;

/**
 * The grants as one NATS user's permissions: what the server lets a member's credential publish and
 * subscribe to, closed by default.
 *
 * - **It writes only requests**, to its own slots, each named, and its own keys: its record, wake
 *   record and unread entries. Every record of the board is the forwarder's to write.
 * - **It reads under its grants**, by direct get by subject: the records of messages to it, and of
 *   messages from itself and from each member it may read; the refusals of its own requests; and the
 *   forwarders' records. It may not ask for a stream's or a consumer's information beyond its own
 *   consumers', so it learns no subject, id or entry beyond those. The
 *   stream sequences the server reports with what it reads and writes still show how much the board
 *   holds and when it grew, which the owner accepts (TECH_DEBT).
 * - **It lists** the posts from itself and from each member it may read; a member whose grants let
 *   it post to no one, as a recorder's do, lists every filter it may get, facts and posts to it
 *   included, which is what the board's `records` reads. Each listing permission names one view and
 *   one filter, so carrying them only for that member keeps every other reader's credential as
 *   small as its posts' listings make it.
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
  const postsFrom = sources.map(({ from, length }) => SUBJECTS.postsFrom(from, length));
  const factsFrom = sources.map(({ from, length }) => SUBJECTS.factsFrom(from, length));
  const listener = SUBJECTS.listener(member);
  const views = SUBJECTS.views(member);
  const ownKeys = (bucket) => `$KV.${bucket}.${key}.=.>`;
  const records = [SUBJECTS.postsTo(member), SUBJECTS.factsTo(member), ...postsFrom, ...factsFrom];
  const listed = mayPostAny(grants, member) ? postsFrom : records;
  const listings = [
    ...listed.map((filter) => [STREAM, filter]),
    [`KV_${BUCKETS.unread}`, ownKeys(BUCKETS.unread)],
    [`KV_${BUCKETS.presence}`, `$KV.${BUCKETS.presence}.${key}`],
    [`KV_${BUCKETS.wakes}`, `$KV.${BUCKETS.wakes}.${key}`],
  ];
  const allow = [
    ...Array.from({ length: SLOTS }, (_, slot) => SUBJECTS.request(member, slot)),
    `$KV.${BUCKETS.presence}.${key}`,
    `$KV.${BUCKETS.wakes}.${key}`,
    `$KV.${BUCKETS.unread}.${SUBJECTS.unreadOf(member)}`,
    ...[...records, SUBJECTS.refusalsOf(member), SUBJECTS.doneOf(member)].map((filter) => `${DIRECT}${filter}`),
    ...listings.flatMap(([stream, filter]) => views.map((view) => `${API}.CONSUMER.CREATE.${stream}.${view}.${filter}`)),
    ...[...new Set(listings.map(([stream]) => stream))].flatMap((stream) => views.flatMap((view) => [`${API}.CONSUMER.INFO.${stream}.${view}`, `${API}.CONSUMER.DELETE.${stream}.${view}`])),
    `${API}.CONSUMER.CREATE.${STREAM}.${listener}.${SUBJECTS.postsTo(member)}`,
    `${API}.CONSUMER.MSG.NEXT.${STREAM}.${listener}`,
    `$JS.ACK.${STREAM}.${listener}.>`,
    `${API}.DIRECT.GET.${REQUESTS}.${SUBJECTS.requestsOf(member)}`,
    `${API}.DIRECT.GET.KV_${BUCKETS.presence}.>`,
    `${API}.DIRECT.GET.KV_${BUCKETS.forwarders}`,
    `${API}.DIRECT.GET.KV_${BUCKETS.unread}.${ownKeys(BUCKETS.unread)}`,
  ];
  return { pub: { allow }, sub: { allow: [`${SUBJECTS.inboxPrefix(member)}.>`] } };
}

/** Whose messages a member may read, besides those to it: each such sender, with each length of the ids it may address, or that may record what it says. */
function sourcesRead(grants, member) {
  const defined = [...grants.members.keys()].map((id) => MemberId.parse(id));
  const lengths = (members) => [...new Set(members.map((one) => one.segments.length))].sort((a, b) => a - b);
  return defined.filter((from) => mayRead(grants, member, from))
    .flatMap((from) => lengths(defined.filter((to) => mayPost(grants, from, to) || mayRecord(grants, to, from))).map((length) => ({ from, length })));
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
  return [SUBJECTS.postsTo(member), ...sourcesRead(grants, member).map(({ from, length }) => SUBJECTS.postsFrom(from, length))];
}

/**
 * The permissions of a forwarder, the installation's writer of the board: it reads every request and
 * removes each once decided, reads and writes the board's record, from its leader where a message's
 * place or a write just refused is asked about, keeps its own record in
 * `forwarders`, and reads which members the installation issued credentials to in `issued`. To
 * decide which messages no session was in reach to read, it reads the posts not yet read in `unread`, and
 * each member's record in `presence` and wake record in `wakes`. It makes no stream, and writes no
 * member's keys.
 *
 * @returns {{ pub: { allow: string[] }, sub: { allow: string[] } }}
 */
export function forwarderPermissions() {
  return {
    pub: {
      allow: [
        'board.>',
        `$KV.${BUCKETS.forwarders}.>`,
        `${API}.STREAM.INFO.${STREAM}`,
        `${API}.DIRECT.GET.${STREAM}`,
        `${API}.DIRECT.GET.${STREAM}.>`,
        `${API}.STREAM.MSG.DELETE.${REQUESTS}`,
        ...[STREAM, REQUESTS, `KV_${BUCKETS.issued}`, `KV_${BUCKETS.unread}`, `KV_${BUCKETS.wakes}`].map((stream) => `${API}.STREAM.MSG.GET.${stream}`),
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
 * The filters of the posts `from` sent that a credential with these permissions may list, read back
 * from what `permissionsFor` wrote: one for each length of the ids `from` may address, so a reader's
 * permissions grow with the members it may read rather than with whom they address.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @param {MemberId} from
 * @returns {string[]} none where the credential may not read `from`
 */
export function readableFilters(permissions, from) {
  const suffix = `.=.*.${SUBJECTS.memberKey(from)}`;
  return postFilters(permissions).filter((filter) => filter.endsWith(suffix));
}

/**
 * Every filter of posts a credential with these permissions may get by subject: those to it, and
 * those from each member it may read.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @returns {string[]}
 */
export function postFilters(permissions) {
  return gettable(permissions, 'board.post.');
}

/**
 * Every filter of facts a credential with these permissions may get by subject: those about
 * messages to it, and about messages from each member it may read.
 *
 * @param {{ pub: { allow: string[] } }} permissions
 * @returns {string[]}
 */
export function factFilters(permissions) {
  return gettable(permissions, 'board.fact.');
}

function gettable(permissions, prefix) {
  return permissions.pub.allow.filter((subject) => subject.startsWith(`${DIRECT}${prefix}`)).map((subject) => subject.slice(DIRECT.length));
}
