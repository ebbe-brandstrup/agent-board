import { createHash } from 'node:crypto';
import { mayShow } from './grants.mjs';
import { BoardId } from './ids.mjs';
import { MemberId, requireMemberId } from './member-id.mjs';
import { memberListOf } from './member-list.mjs';
import { FILED_BY } from './records.mjs';
import { BoardRefusal } from './refusal.mjs';
import { holding, parsedJson, shaped } from './shape.mjs';
import { isPartyTo, threadFor, THREAD_KINDS } from './threads.mjs';

/** How many threads a page of a listing gives where its reader does not say, and the most it gives whatever the reader says. */
export const DEFAULT_THREADS = 50;
export const MAX_THREADS = 500;

/** The kinds a listing gives where its reader names none: asides are listed only when asked for. */
const LISTED_KINDS = Object.freeze(['conversation', 'unfiled']);

/** What a label says in the place of a thing its thread has not. No digest and no kind is written so. */
const NONE = '=';
const DIGEST_LENGTH = 32;
const TOKEN = `(?:[0-9a-f]{${DIGEST_LENGTH}}|${NONE})`;
const LABEL = new RegExp(`^(open|finished|emptied)\\.(unread|read)\\.(${THREAD_KINDS.join('|')}|${NONE})\\.(${TOKEN})\\.(${TOKEN})\\.(0|[1-9]\\d*)\\.([^.]+)$`);

/** What a label's tokens say, in their order. */
export const LABEL_PARTS = Object.freeze(['state', 'unread', 'kind', 'project', 'effort', 'place', 'id']);

const REFUSAL = { code: 'bad-record', what: 'what the board keeps of a thread' };
const EMPTIED = { id: 'text', emptied: 'boolean' };
const THREAD = {
  id: 'text', project: 'line?', effort: 'line?', firstLine: 'line?', first: 'text', last: 'text', lastFrom: 'text', unread: 'count', finished: 'boolean', filings: 'object', kind: 'text', participants: 'list',
};
const FILINGS = Object.fromEntries(FILED_BY.map((mark) => [mark, 'count']));

/**
 * What a board keeps of each thread for each member that has or had a post in it, and how a listing
 * is made from it. An entry has a name and a text. The text holds the thread as the member has it
 * (`threadFor`). The name holds a label of all a listing chooses, orders and counts threads by, so a
 * listing reads the entries of the threads it gives and no other.
 *
 * A project and an effort are any line of text, and a name is a file's or a subject's token, so a
 * label holds their digests, and a listing limited by one compares digests.
 *
 * @typedef {import('./threads.mjs').Thread} Thread
 * @typedef {Readonly<{ id: string, state: 'open' | 'finished' | 'emptied', unread: boolean, kind: string, project: string, effort: string, place: number }>} ThreadLabel
 *   `emptied` where no post from or to the member is left in the thread, which then is in no listing;
 *   `project` and `effort` as `tokenOf` gives them; `place`, that of the thread's last post in the
 *   board's order
 * @typedef {Readonly<{ state?: 'open', kinds: readonly string[], project?: string, effort?: string, before: number, limit: number, counted: boolean }>} ListingAsked
 *   a listing as `listingAsked` reads it: `project` and `effort` as labels hold them, and `counted`
 *   whether its answer gives a total
 */

/**
 * The entries of one thread: one for each participant when `grants` is omitted, or, when `grants` is
 * given, one for each participant, each defined member whose grants admit at least one post in `held`,
 * and each member in `existingReaders` (which receives an `emptied` entry if it can no longer see any
 * post in the thread).
 *
 * @param {BoardId} id
 * @param {{ place: number, address?: { from?: MemberId, to?: MemberId }, record?: import('./records.mjs').Post | import('./records.mjs').Fact | import('./records.mjs').RecurringFact }[]} held
 * @param {import('./grants.mjs').Grants} [grants]
 * @param {{ existingReaders?: Iterable<MemberId> }} [options]
 * @returns {{ member: MemberId, label: string, text: string }[]}
 */
export function entriesOf(id, held, grants, { existingReaders = [] } = {}) {
  const inOrder = held.filter(({ record }) => record !== undefined).sort((one, other) => one.place - other.place);
  const records = inOrder.map(({ record }) => record);
  const placeOf = (post) => inOrder.find(({ record }) => record.kind === 'post' && record.id.equals(post)).place;
  const members = new Map(held.flatMap(({ address }) => [address?.from, address?.to]).filter((member) => member !== undefined).map((member) => [member.toString(), member]));
  if (grants !== undefined) {
    const addresses = held.map(({ address }) => address).filter((address) => address !== undefined);
    for (const key of grants.members.keys()) {
      const candidate = MemberId.parse(key);
      if (addresses.some((address) => mayShow(grants, candidate, address))) members.set(key, candidate);
    }
    for (const reader of existingReaders) members.set(reader.toString(), reader);
  }
  return [...members.values()].map((member) => {
    const maySee = grants === undefined ? undefined : (post) => isPartyTo(member, post) || mayShow(grants, member, post);
    const thread = threadFor(member, { id, records, ...(maySee === undefined ? {} : { maySee }) });
    return { member, label: threadLabel({ id, thread, place: thread === undefined ? 0 : placeOf(thread.last) }), text: serialiseThread(id, thread) };
  });
}

/**
 * Deterministic opaque revision token for a reader's view of threads (`--if-changed`).
 *
 * @param {unknown} parts canonical inputs representing everything that can change a reader's threads
 * @returns {string} 32-character hex digest
 */
export function threadRevision(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, DIGEST_LENGTH);
}

/**
 * Canonical digest of the grants affecting one reader's thread listing on a local board: its `read`
 * and `inbox` sets, the descriptions of members it may address, and all retirements.
 *
 * @param {import('./grants.mjs').Grants} grants
 * @param {MemberId} reader
 * @returns {string}
 */
export function readerGrantsDigest(grants, reader) {
  const permissions = grants.members.get(reader.toString());
  const read = [...(permissions?.mayRead ?? [])].sort();
  const inbox = [...(permissions?.mayReadInbox ?? [])].sort();
  const addressable = memberListOf(grants, reader).map(({ id, project, effort, role }) => ({ id: id.toString(), project, effort, role }));
  const retired = [...grants.retired].sort(([a], [b]) => a.localeCompare(b)).map(([member, successor]) => [member, successor.toString()]);
  return threadRevision({ read, inbox, addressable, retired });
}

/**
 * Canonical SHA-256 hex digest of every member's `read`/`inbox` grants and every retirement on the
 * board, used by the NATS forwarder to detect when thread entries must be republished.
 *
 * @param {import('./grants.mjs').Grants} grants
 * @returns {string}
 */
export function grantsSnapshotHash(grants) {
  const members = [...grants.members].sort(([a], [b]) => a.localeCompare(b))
    .map(([id, permissions]) => [id, [...permissions.mayRead].sort(), [...permissions.mayReadInbox].sort()]);
  const retired = [...grants.retired].sort(([a], [b]) => a.localeCompare(b)).map(([member, successor]) => [member, successor.toString()]);
  return createHash('sha256').update(JSON.stringify({ members, retired })).digest('hex');
}

/** @param {string | undefined} line @returns {string} what a label holds of a thread's project or effort */
function tokenOf(line) {
  return line === undefined ? NONE : createHash('sha256').update(line).digest('hex').slice(0, DIGEST_LENGTH);
}

/**
 * @param {{ id: BoardId, thread: Thread | undefined, place: number }} entry the thread as a member has
 *   it, undefined where it holds none of the member's posts any more; and the place of its last post
 * @returns {string} the entry's label: seven tokens of letters, digits and `=`, joined by dots
 */
export function threadLabel({ id, thread, place }) {
  if (thread === undefined) return ['emptied', 'read', NONE, NONE, NONE, 0, id].join('.');
  return [thread.finished ? 'finished' : 'open', thread.unread > 0 ? 'unread' : 'read', thread.kind, tokenOf(thread.project), tokenOf(thread.effort), place, id].join('.');
}

/** @param {string} text @returns {ThreadLabel | undefined} undefined for text `threadLabel` does not write */
export function parseLabel(text) {
  const [, state, unread, kind, project, effort, place, id] = LABEL.exec(text) ?? [];
  if (state === undefined || !Number.isSafeInteger(Number(place)) || !isBoardId(id)) return undefined;
  return Object.freeze({ id, state, unread: unread === 'unread', kind, project, effort, place: Number(place) });
}

/** @param {BoardId} id @param {Thread | undefined} thread as `threadLabel` takes them @returns {string} the entry's text */
export function serialiseThread(id, thread) {
  return JSON.stringify(thread ?? { id, emptied: true });
}

/**
 * @param {string} text
 * @returns {Thread | undefined} undefined for an entry that says the thread is emptied
 * @throws {BoardRefusal} `bad-record` for text `serialiseThread` does not write
 */
export function parseThread(text) {
  const plain = parsedJson(text, REFUSAL);
  if (plain?.emptied !== undefined) {
    shaped(plain, EMPTIED, REFUSAL);
    return undefined;
  }
  const { id, first, last, lastFrom, filings, kind, participants, ...rest } = shaped(plain, THREAD, REFUSAL);
  if (!THREAD_KINDS.includes(kind)) throw new BoardRefusal(REFUSAL.code, `${REFUSAL.what} is of a kind that is none of ${THREAD_KINDS.join(', ')}`);
  return holding(REFUSAL, () => Object.freeze({
    ...rest,
    id: BoardId.parse(id),
    first: BoardId.parse(first),
    last: BoardId.parse(last),
    lastFrom: MemberId.parse(lastFrom),
    filings: shaped(filings, FILINGS, REFUSAL),
    kind,
    participants: participants.map((member) => MemberId.parse(member)),
  }));
}

/**
 * Reads what a listing is asked for. Every limit given applies together.
 *
 * @param {{ open?: boolean, kinds?: readonly string[], project?: string, effort?: string, after?: string, limit?: number }} asked
 *   `open` limits it to threads not finished; `kinds` are of `THREAD_KINDS`, `conversation` and
 *   `unfiled` where none is named; `after` is the `next` of the page before; `limit` is how many
 *   threads to give, `DEFAULT_THREADS` where it is not given and `MAX_THREADS` at most, and 0 gives a total alone
 * @returns {ListingAsked}
 * @throws {BoardRefusal} `bad-position` for an `after` no page gives
 */
export function listingAsked({ open = false, kinds = [], project, effort, of, ifChanged, after, limit = DEFAULT_THREADS } = {}) {
  return Object.freeze({
    ...(open ? { state: 'open' } : {}),
    kinds: kinds.length === 0 ? LISTED_KINDS : [...new Set(kinds)],
    ...(project === undefined ? {} : { project: tokenOf(project) }),
    ...(effort === undefined ? {} : { effort: tokenOf(effort) }),
    ...(of === undefined ? {} : { of: requireMemberId(of) }),
    ...(ifChanged === undefined ? {} : { ifChanged }),
    before: after === undefined ? Infinity : placeIn(after),
    limit: Math.min(limit, MAX_THREADS),
    counted: open && after === undefined,
  });
}

/**
 * Pure walk (`src/walk.mjs`) that scans precomputed thread entries in descending `place` order when
 * filtering by `--of <member>`, yielding `{ ask: 'entries', ids }` batches and returning the page,
 * its `next` cursor, and (when `asked.counted`) the matching labels for `totalOf`.
 *
 * @param {ThreadLabel[]} labels
 * @param {ListingAsked & { of: MemberId }} asked
 * @param {number} batchSize
 * @returns {Generator<{ ask: 'entries', ids: string[] }, { given: Thread[], next: string | undefined, matchedLabels: ThreadLabel[] }, (Thread | { id: unknown, unreadable: string } | undefined)[]>}
 */
export function* filteredPageWalk(labels, asked, batchSize) {
  if (!asked.counted && asked.limit === 0) return { given: [], next: undefined, matchedLabels: [] };
  const of = asked.of;
  const candidates = labels
    .filter((label) => isListed(label, asked) && (asked.counted || label.place < asked.before))
    .sort((one, other) => other.place - one.place);
  const matched = [];
  for (let at = 0; at < candidates.length; at += batchSize) {
    const slice = candidates.slice(at, at + batchSize);
    const entries = yield { ask: 'entries', ids: slice.map(({ id }) => id) };
    for (let index = 0; index < slice.length; index += 1) {
      const entry = entries[index];
      if (entry === undefined || entry.unreadable !== undefined) continue;
      if (entry.participants.some((member) => member.equals(of))) matched.push({ label: slice[index], entry });
    }
    if (!asked.counted && matched.length > asked.limit) break;
  }
  const pageMatches = asked.counted ? matched.filter(({ label }) => label.place < asked.before) : matched;
  const given = pageMatches.slice(0, asked.limit);
  const next = given.length > 0 && pageMatches.length > given.length ? String(given.at(-1).label.place) : undefined;
  return { given: given.map(({ entry }) => entry), next, matchedLabels: matched.map(({ label }) => label) };
}

/**
 * One page of a listing, the thread with the latest post first.
 *
 * @param {ThreadLabel[]} labels every thread of the reader's, one label each
 * @param {ListingAsked} asked
 * @returns {{ given: ThreadLabel[], next: string | undefined }} the threads the page gives, and what
 *   the next page is asked for `after`, undefined where none follows
 */
export function pageOf(labels, asked) {
  const following = labels.filter((label) => isListed(label, asked) && label.place < asked.before).sort((one, other) => other.place - one.place);
  const given = following.slice(0, asked.limit);
  return { given, next: given.length > 0 && following.length > given.length ? String(given.at(-1).place) : undefined };
}

/**
 * @param {ThreadLabel[]} labels as `pageOf` takes them
 * @param {ListingAsked} asked
 * @returns {{ threads: number, unread: number }} how many threads match, on every page together, and how
 *   many of them hold a post to the reader that is unread (`isUnread`)
 */
export function totalOf(labels, asked) {
  const matching = labels.filter((label) => isListed(label, asked));
  return { threads: matching.length, unread: matching.filter(({ unread }) => unread).length };
}

function isListed(label, { state, kinds, project, effort }) {
  return label.state !== 'emptied' && kinds.includes(label.kind)
    && [[state, label.state], [project, label.project], [effort, label.effort]].every(([asked, held]) => asked === undefined || asked === held);
}

function placeIn(after) {
  const place = Number(after);
  if (!/^(0|[1-9]\d*)$/.test(after) || !Number.isSafeInteger(place)) throw new BoardRefusal('bad-position', `${JSON.stringify(after)} is not where a page of threads ended`);
  return place;
}

function isBoardId(text) {
  try {
    return BoardId.parse(text).toString() === text;
  } catch (error) {
    if (error instanceof BoardRefusal) return false;
    throw error;
  }
}
