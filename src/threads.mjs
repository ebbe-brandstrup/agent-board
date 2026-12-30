import { isUnread } from './outcomes.mjs';
import { FILED_BY } from './records.mjs';
import { MAX_SHORT_LINE_LENGTH } from './short-line.mjs';

/** The marks of replies a door filed for a turn no ask claimed, each naming the kind of a thread of them alone. */
const UNCLAIMED = ['unfiled', 'aside'];

/** The kinds a thread is of (`Thread`'s `kind`). */
export const THREAD_KINDS = Object.freeze(['conversation', ...UNCLAIMED]);

/** Line breaks, including Unicode line and paragraph separators. */
const LINE_BREAKS = /\r\n|\r|\n|\u2028|\u2029/;
/** Remaining control characters, replaced with spaces when making a single-line preview. */
const CONTROLS = /\p{Cc}/gu;

/**
 * The first non-empty line of `text`, normalized to a short line (`isShortLine`) of at most
 * `MAX_SHORT_LINE_LENGTH` UTF-16 code units without splitting a surrogate pair; undefined where
 * `text` holds no non-empty line.
 *
 * @param {string} text
 * @returns {string | undefined}
 */
export function firstLineOf(text) {
  for (const raw of text.split(LINE_BREAKS)) {
    const line = raw.replace(CONTROLS, ' ').trim();
    if (line === '') continue;
    if (line.length <= MAX_SHORT_LINE_LENGTH) return line;
    const end = isHighSurrogate(line.charCodeAt(MAX_SHORT_LINE_LENGTH - 1)) ? MAX_SHORT_LINE_LENGTH - 1 : MAX_SHORT_LINE_LENGTH;
    return line.slice(0, end).trimEnd();
  }
  return undefined;
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * @typedef {import('./ids.mjs').BoardId} BoardId
 * @typedef {import('./member-id.mjs').MemberId} MemberId
 * @typedef {import('./records.mjs').Post} Post
 * @typedef {import('./records.mjs').Fact} Fact
 * @typedef {import('./records.mjs').RecurringFact} RecurringFact
 * @typedef {Readonly<{ id: BoardId, project?: string, effort?: string, firstLine?: string, first: BoardId, last: BoardId,
 *   lastFrom: MemberId, unread: number, finished: boolean,
 *   filings: { agent: number, default: number, unfiled: number, aside: number },
 *   kind: 'conversation' | 'unfiled' | 'aside', participants: MemberId[] }>} Thread
 *   one thread as one member has it: what it is about; its first post, the one it is named for while
 *   that is in it, and its last, and who wrote the last; how many posts to the member are unread
 *   (`isUnread`); whether it is finished for the member; how many posts stand where each way of filing a
 *   turn put them; its kind, `unfiled` or `aside` while it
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
 * One thread as one reader has it, from the posts `maySee` admits (by default those from or to
 * `member` alone). `unread` counts visible posts to `member` that are unread (0 where `member` is
 * not a party), and `finished` is false where `member` has no visible own post in the thread.
 *
 * @param {MemberId} member
 * @param {{ id: BoardId, records: (Post | Fact | RecurringFact)[], maySee?: (post: Post) => boolean }} thread its id,
 *   and in the board's order every post posted in it or filed into it at any time, with every fact
 *   that ends a post's being unread (`KINDS_ENDING_UNREAD`), every filing of those posts and every
 *   fact about the thread; records of other threads change nothing
 * @returns {Thread | undefined} undefined where no visible post is in the thread
 */
export function threadFor(member, { id, records, maySee = (post) => isPartyTo(member, post) }) {
  const visible = records.filter((record) => record.kind === 'post' && maySee(record));
  const filed = filings(records);
  const posts = visible.filter((post) => (filed.get(post.id.toString())?.thread ?? post.thread).equals(id));
  if (posts.length === 0) return undefined;
  const own = records.filter((record) => record.kind === 'post' && isPartyTo(member, record));
  const isParty = posts.some((post) => isPartyTo(member, post));
  const unmoved = posts.filter((post) => !filed.has(post.id.toString()));
  const [first, last] = [headOf(id, posts), posts.at(-1)];
  const firstLine = firstLineOf(first.text);
  return Object.freeze({
    id,
    ...subjectOf(id, first, records),
    ...(firstLine === undefined ? {} : { firstLine }),
    first: first.id,
    last: last.id,
    lastFrom: last.from,
    unread: unreadBy(member, posts, records),
    finished: isParty && isFinishedFor(member, { id, own, records }),
    filings: filingMarks(unmoved),
    kind: kindOf(posts, unmoved),
    participants: participantsOf(posts),
  });
}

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
  const factsByPost = Map.groupBy(records.filter(({ kind }) => kind === 'fact'), ({ about }) => about.toString());
  const factsOf = (post) => Object.fromEntries((factsByPost.get(post.id.toString()) ?? []).map((record) => [record.fact, record]));
  return posts.filter((post) => post.to.equals(member) && isUnread(factsOf(post))).length;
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

export function isPartyTo(member, { from, to }) {
  return from.equals(member) || to.equals(member);
}

function isFact(record, fact) {
  return record.kind === 'fact' && record.fact === fact;
}
