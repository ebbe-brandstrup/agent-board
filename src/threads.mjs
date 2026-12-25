import { FILED_BY } from './records.mjs';

/** The marks of replies a door filed for a turn no ask claimed, each naming the kind of a thread of them alone. */
const UNCLAIMED = ['unfiled', 'aside'];

/** The kinds a thread is of (`Thread`'s `kind`). */
export const THREAD_KINDS = Object.freeze(['conversation', ...UNCLAIMED]);

/**
 * @typedef {import('./ids.mjs').BoardId} BoardId
 * @typedef {import('./member-id.mjs').MemberId} MemberId
 * @typedef {import('./records.mjs').Post} Post
 * @typedef {import('./records.mjs').Fact} Fact
 * @typedef {import('./records.mjs').RecurringFact} RecurringFact
 * @typedef {Readonly<{ id: BoardId, project?: string, effort?: string, first: BoardId, last: BoardId,
 *   lastFrom: MemberId, unread: number, finished: boolean,
 *   filings: { agent: number, default: number, unfiled: number, aside: number },
 *   kind: 'conversation' | 'unfiled' | 'aside', participants: MemberId[] }>} Thread
 *   one thread as one member has it: what it is about; its first post, the one it is named for while
 *   that is in it, and its last, and who wrote the last; how many posts to the member it has not read; whether it is finished for the member; how
 *   many posts stand where each way of filing a turn put them; its kind, `unfiled` or `aside` while it
 *   holds nothing but replies of that one mark that nobody has moved, and `conversation` otherwise, so a
 *   reader can keep those apart from the conversations; and the members its posts are from
 *   and to, the member included, in id order
 *
 * Wherever this module takes records it takes them in the order the board recorded them, and that
 * order alone says what came before what. Their times are never compared, since two clocks may have
 * written them.
 */

/**
 * @param {Post} post
 * @param {Iterable<Post | Fact | RecurringFact>} records in the board's order, every filing of the post among them
 * @returns {BoardId} the thread the post is in: the one it was last filed into, else the one it was posted in
 */
export function currentThread(post, records) {
  return filings(records).get(post.id.toString())?.thread ?? post.thread;
}

/**
 * One thread as one member has it, from the posts that are from or to that member alone: a post
 * between two others is neither counted nor named, and opens nothing.
 *
 * @param {MemberId} member
 * @param {{ id: BoardId, records: (Post | Fact | RecurringFact)[] }} thread its id, and in the
 *   board's order every post posted in it or filed into it at any time, with every read and filing of
 *   those posts and every fact about the thread; records of other threads change nothing
 * @returns {Thread | undefined} undefined where no post from or to the member is in the thread
 */
export function threadFor(member, { id, records }) {
  const own = records.filter((record) => record.kind === 'post' && isPartyTo(member, record));
  const filed = filings(records);
  const posts = own.filter((post) => (filed.get(post.id.toString())?.thread ?? post.thread).equals(id));
  if (posts.length === 0) return undefined;
  const unmoved = posts.filter((post) => !filed.has(post.id.toString()));
  const [first, last] = [headOf(id, posts), posts.at(-1)];
  return Object.freeze({
    id,
    ...subjectOf(id, first, records),
    first: first.id,
    last: last.id,
    lastFrom: last.from,
    unread: unreadBy(member, posts, records),
    finished: isFinishedFor(member, { id, own, records }),
    filings: filingMarks(unmoved),
    kind: kindOf(posts, unmoved),
    participants: participantsOf(posts),
  });
}

/**
 * The threads whose `threadFor` a new record may change, for some member.
 *
 * @param {Post | Fact | RecurringFact} record the record just made
 * @param {{ post?: Post, facts: RecurringFact[] }} before the post the record is or is about, needed
 *   but for a fact about a thread; and every filing of that post made before the record, in the
 *   board's order
 * @returns {BoardId[]} each once: for a filing, the thread the post left and the one it joined
 */
export function threadsTouched(record, { post, facts }) {
  if (record.kind === 'post') return [record.thread];
  if (ABOUT_A_THREAD.includes(record.fact)) return [record.about];
  if (record.fact === 'read') return [currentThread(post, facts)];
  if (record.fact !== 'filed') return [];
  const left = currentThread(post, facts);
  return left.equals(record.thread) ? [left] : [left, record.thread];
}

const ABOUT_A_THREAD = ['placed', 'finished', 'reopened'];

/** The latest filing of each post filed, keyed by the post's id as text. */
function filings(records) {
  const latest = new Map();
  for (const record of records) if (isFact(record, 'filed')) latest.set(record.about.toString(), record);
  return latest;
}

/** The post whose id is the thread's, while it is there, however much older a post moved in beside it; else the earliest left. */
function headOf(id, posts) {
  return posts.find((post) => post.id.equals(id)) ?? posts[0];
}

/** The project and effort of the thread's latest placing, taken whole, else those its first post was stamped with. */
function subjectOf(id, first, records) {
  const { project, effort } = records.findLast((record) => isFact(record, 'placed') && record.about.equals(id)) ?? first;
  return { ...(project === undefined ? {} : { project }), ...(effort === undefined ? {} : { effort }) };
}

function unreadBy(member, posts, records) {
  const read = new Set(records.filter((record) => isFact(record, 'read')).map(({ about }) => about.toString()));
  return posts.filter((post) => post.to.equals(member) && !read.has(post.id.toString())).length;
}

/** Whether the member's latest word on the thread is that it is finished, and no post of its own has come into it since. */
function isFinishedFor(member, { id, own, records }) {
  const word = records.findLastIndex((record) => (isFact(record, 'finished') || isFact(record, 'reopened')) && record.about.equals(id) && record.by.equals(member));
  if (word === -1 || records[word].fact === 'reopened') return false;
  const ownIds = new Set(own.map((post) => post.id.toString()));
  return !records.slice(word + 1).some((record) => cameInto(id, record) && ownIds.has(subjectPost(record)));
}

function cameInto(id, record) {
  return (record.kind === 'post' || isFact(record, 'filed')) && record.thread.equals(id);
}

/** The id, as text, of the post a post record is, or a filing is about. */
function subjectPost(record) {
  return (record.kind === 'post' ? record.id : record.about).toString();
}

function kindOf(posts, unmoved) {
  const marks = new Set(posts.map(({ filedBy }) => filedBy));
  const [mark] = marks;
  return unmoved.length === posts.length && marks.size === 1 && UNCLAIMED.includes(mark) ? mark : 'conversation';
}

function filingMarks(posts) {
  return Object.fromEntries(FILED_BY.map((mark) => [mark, posts.filter(({ filedBy }) => filedBy === mark).length]));
}

function participantsOf(posts) {
  const members = new Map(posts.flatMap(({ from, to }) => [from, to]).map((member) => [member.toString(), member]));
  return [...members.keys()].sort().map((id) => members.get(id));
}

function isPartyTo(member, { from, to }) {
  return from.equals(member) || to.equals(member);
}

function isFact(record, fact) {
  return record.kind === 'fact' && record.fact === fact;
}
