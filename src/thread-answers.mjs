import { noThread } from './forwarder/thread-decisions.mjs';
import { statesSaid, withStates } from './member-list.mjs';
import { totalOf } from './thread-listing.mjs';
import { currentThread } from './threads.mjs';
import { factsAnswered, isStandIn, readOrStandIn } from './unreadable.mjs';

/**
 * What a reader is given of threads, the same on every board: one thread's posts, and the threads of
 * a listing with who else is in each.
 *
 * @typedef {import('./ids.mjs').BoardId} BoardId
 * @typedef {import('./member-id.mjs').MemberId} MemberId
 * @typedef {import('./records.mjs').Post} Post
 * @typedef {Readonly<{ id: BoardId, unreadable: string }>} StandIn
 */

/**
 * The posts from and to a reader that are in a thread now, in the order they are given.
 *
 * @param {MemberId} reader
 * @param {BoardId} thread
 * @param {{ id: BoardId, address: { from?: MemberId, to?: MemberId } | undefined, post: () => Post, facts: () => object, log: () => object[] }[]} messages
 *   in the board's order, every message that was ever in the thread, or every one of those from or to
 *   the reader: whom it is between, and what reads its post, its facts (`heldFacts`) and its log
 *   (`heldLog`), each throwing `unreadableMessage` where it cannot be read
 * @returns {((Post & { facts: object }) | StandIn)[]} each post whole with its `facts`, as `factsAnswered`
 *   gives them, or the stand-in of one that cannot be read
 * @throws {import('./refusal.mjs').BoardRefusal} `unknown-thread` where there is none, the same answer
 *   for a thread between others as for one the board does not hold
 */
export function threadShown(reader, thread, messages, maySee = (address) => isParty(reader, address)) {
  const shown = messages.filter((message) => maySee(message.address)).flatMap((message) => shownIn(thread, message));
  if (shown.length === 0) throw noThread(thread);
  return shown;
}

/** The message as `threadShown` gives it, or none where it is in another thread now. One that cannot be read is taken to be where it was put last, as far as that can be read. */
function shownIn(thread, { id, post, facts, log }) {
  const readLog = readOrStandIn(id, log);
  if (isStandIn(readLog)) return [readLog];
  const readPost = readOrStandIn(id, () => ({ ...post(), facts: factsAnswered(facts(), readLog) }));
  const postedIn = isStandIn(readPost) ? thread : readPost.thread;
  return currentThread({ id, thread: postedIn }, readLog).equals(thread) ? [readPost] : [];
}

function isParty(member, address) {
  return address?.from?.equals(member) === true || address?.to?.equals(member) === true;
}

/**
 * What a listing gives in the place of a thread whose entry it cannot read, so the rest are given.
 *
 * @param {BoardId | string} id
 * @returns {StandIn}
 */
export function threadStandIn(id) {
  return Object.freeze({ id, unreadable: `the board cannot read what it keeps of the thread ${id} for a listing; \`board thread ${id}\` gives its posts` });
}

/**
 * The threads of a listing as their reader is given them: each as the board keeps it, but with
 * `participants` the others in it, and each of them with what the reader is shown of it.
 *
 * @param {MemberId} reader
 * @param {(import('./threads.mjs').Thread | StandIn)[]} threads
 * @param {{ listed: import('./member-list.mjs').ListedMember[],
 *   lookUps: import('./member-list.mjs').MemberLookUps }} members whom the reader may address, whose
 *   fields it is shown, and what is asked of each member shown
 * @returns {Promise<object[]>} a stand-in as it is
 */
export async function threadsShown(reader, threads, { listed, lookUps }) {
  const fields = new Map(listed.map(({ id, project, effort, role }) => [id.toString(), { project, effort, role }]));
  const others = new Map(threads.flatMap(({ participants = [] }) => participants).filter((member) => !member.equals(reader)).map((member) => [member.toString(), { id: member, ...given(fields.get(member.toString())) }]));
  const shown = new Map((await withStates([...others.values()], lookUps)).map((member) => [member.id.toString(), member]));
  return threads.map((thread) => (isStandIn(thread) ? thread : { ...thread, participants: thread.participants.map((member) => shown.get(member.toString())).filter((member) => member !== undefined) }));
}

/**
 * One page of a listing as the port's `threads` gives it.
 *
 * @template T
 * @param {{ threads: T[], next?: string, labels: import('./thread-listing.mjs').ThreadLabel[], asked: import('./thread-listing.mjs').ListingAsked }} listing
 *   the page's threads, what the page after it is asked for with, as `pageOf` gives it, and the label of every thread the total is counted over
 * @returns {{ threads: T[], next?: string, total?: { threads: number, unread: number } }} `next` where a page follows, and `total` where it was asked for
 */
export function listingGiven({ threads, next, labels, asked, revision }) {
  return {
    threads,
    ...(next === undefined ? {} : { next }),
    ...(asked.counted ? { total: totalOf(labels, asked) } : {}),
    ...(revision === undefined ? {} : { revision }),
  };
}

/**
 * What a listing of threads prints. An unchanged answer (`{ unchanged: true, revision }`) passes
 * through as it is with no `means`.
 *
 * @param {{ threads?: object[], next?: string, total?: { threads: number, unread: number }, revision?: string, unchanged?: true }} page as the port's `threads` gives it
 * @returns {object}
 */
export function answerOfListing(page) {
  if (page.unchanged === true) return page;
  return { ...page, means: statesSaid(page.threads.flatMap(({ participants = [] }) => participants)) };
}

/** @param {object[]} posts as `threadShown` gives them @returns {{ posts: object[] }} what a look at one thread prints */
export function answerOfThread(posts) {
  return { posts };
}

const given = (fields = {}) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
