import path from 'node:path';
import { FACT_KINDS, factKey, isFactKey, recordFromJson } from '../records.mjs';
import { BoardId } from '../ids.mjs';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { standInFor } from '../unreadable.mjs';

/**
 * The local board's views, as values: the form each view of one commit of the record takes, and how
 * a reader reads it back. Every view is a function of the record at its commit, and carries the
 * number of that commit. What the forwarder writes in that form is `view-publication.mjs`'s.
 *
 * - A commit file says in its first line the commit and the record's token for it (`commitLine`), and
 *   holds the posts and then the facts the commit recorded, one line each, with each
 *   record's place in the record (`seq`) and its text as the record holds it. One the forwarder could
 *   not read has no line: what points at it points at no bytes (`isHeldUnread`). It is named by the
 *   commit and written once.
 * - A record's link, named by its message's id and its kind, or for a fact that can happen again
 *   its number in the message's log (`linkName`), says where in a commit
 *   file the record sits (`pointerText`, in `view-publication.mjs`): the commit and the record's line, as a byte offset and
 *   length, so a reader reads that line alone; and whom its message is between, so who may know of
 *   the message is known whatever its line holds. Each is written once.
 * - A member's head, one for each commit that changed it, named by that commit and written once,
 *   holds the ids of the member's unread and of its unacknowledged posts as of that commit, oldest
 *   first. The member's head as of a commit is its newest head at or before it (`headAt`).
 * - A refusal, named by its request and kept under the member that made the request, holds the
 *   refusal and the commit that recorded it. Each is written once.
 * - A page holds pointers, in record order, into one source of a member's records: the posts it
 *   sent or received, or the facts about them, each saying where its record sits and from which
 *   commit. Page `n` of a source holds the records whose ordinals in the source, as the record
 *   counts them, run from `n * PAGE_SIZE`, and is named by the place in the record (`seq`) of its first. Only a
 *   source's last page grows, and it is replaced only by one from a later commit.
 * - The publication mark names the last commit whose every view is written. A reader counts a view
 *   only where the mark covers its commit, so it reads the board as of that one commit. It names the
 *   board too, by the token its record was made with, which an older copy of the record shares. A position
 *   in the records carries both (`Position`).
 */

/** How many pointers one page of a source holds. */
export const PAGE_SIZE = 500;

/** The mark of a board nothing has been published for, which covers no commit. */
export const NO_MARK = Object.freeze({ commit: 0 });

/** The head of a member no commit has changed. */
export const NO_HEAD = Object.freeze({ commit: 0, unread: Object.freeze([]), unacknowledged: Object.freeze([]) });

/** The records a message has at most one of, by kind: its post, and each fact it has once. */
export const RECORD_KINDS = Object.freeze(['post', ...FACT_KINDS]);

/** @param {{ toString: () => string }} id a message's id @param {string} kind `post`, or the key a fact is held under (`factKey`) @returns {string} the name of the record's link */
export function linkName(id, kind) {
  return `${id}.${kind}`;
}

/**
 * Whether the views describe the record's history. The mark vouches for every view there is: for the
 * views up to the commit it names, by that commit's token, and for the views past it, which only a
 * publication of the next commit writes, by the token of the commit it says is being published
 * (`next`). The views describe the record only where each token the mark gives is the record's for
 * its commit, and the board it names is the record. A mark naming commit 0 gives the token the record was made with, and vouches for no
 * views but those of the commit it announces. A mark without a token, with another token, or naming a
 * commit the record does not hold describes another history: one of a copy of the record taken
 * earlier and put back under views published from a later one, or one of a record that was removed,
 * the new one made in its place holding none of its tokens.
 *
 * @param {{ commit: number, token?: string, board?: string, next?: { commit: number, token: string } }} mark
 * @param {(commit: number) => string | undefined} tokenOf the record's token for a commit; undefined
 *   where it holds none
 * @returns {boolean}
 */
export function describesTheRecord(mark, tokenOf) {
  const vouched = ({ commit, token }) => token !== undefined && token === tokenOf(commit);
  return vouched(mark) && vouched({ commit: 0, token: mark.board }) && (mark.next === undefined || vouched(mark.next));
}

/**
 * Whether a view about to be written over the one at its place replaces it. A view is a function of
 * the record at its commit, so one from its own commit with other text, or text that is no view at
 * all, was damaged, and is replaced; one from a later commit is newer than what is about to be
 * written, and is kept. Views of another history are not met here: the publication trusts views only
 * under a mark that vouches for them all, and sets them all aside otherwise (`describesTheRecord`).
 *
 * @param {string | undefined} written a page's or the mark's text as published, undefined for none
 * @param {{ commit: number, text: string }} view the view about to replace it, and the commit it was derived from
 * @returns {boolean}
 */
export function isReplacedBy(written, { commit, text }) {
  if (written === undefined || written === text) return written === undefined;
  const writtenCommit = commitOrUndefined(written);
  return writtenCommit === undefined || writtenCommit <= commit;
}

function commitOrUndefined(text) {
  try {
    return parsedView(text, []).commit;
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/**
 * The commit whose views a forwarder checks next against the record: the one below the commit it
 * checked last, from the mark down to the first, and then from the mark again. The newest are
 * checked first, as members read them most.
 *
 * @param {number | undefined} previous the commit checked last, undefined for none
 * @param {number} mark the commit the publication mark names
 * @returns {number} the commit to check; 0 where the mark covers none
 */
export function nextToCheck(previous, mark) {
  const following = previous === undefined ? mark : previous - 1;
  return following >= 1 && following <= mark ? following : mark;
}

/** @returns {boolean} whether a pointer is to no bytes, as one is to a record the board holds and the forwarder could not read */
export const isHeldUnread = ({ length }) => length === 0;

/** @param {{ commit: number, token: string }} through a commit and the record's token for it @returns {string} the first line of the commit's file, without its end */
export function commitLine({ commit, token }) {
  return JSON.stringify({ commit, token });
}

/** @param {string} text a commit file's first line @returns {string} the record's token for the commit @throws {ViewNotRead} for a line that is not one */
export function tokenInLine(text) {
  const { token } = parsedView(text, ['token']);
  if (typeof token !== 'string') throw badView("a commit's token is text, and this is not");
  return token;
}

/**
 * The record a commit file's line holds, where it is the record of kind `kind` of message `id`.
 *
 * @param {string} text one line of a commit file
 * @param {{ id: string, kind: string }} named what the link or page that pointed here says it holds
 * @returns {{ seq: number, record: object }}
 * @throws {ViewNotRead} where the line is not a record's, or holds another record. It quotes nothing
 *   of the line, which where a link or a page is damaged may be another message's
 */
export function recordInLine(text, { id, kind }) {
  const plain = parsedJson(text);
  const seq = wholeNumber(plain?.seq, 'seq');
  const record = asView(() => recordFromJson(plain.record), 'a line of a commit file is a record');
  const [heldId, heldKind] = record.kind === 'post' ? [record.id.toString(), 'post'] : [record.about.toString(), factKey(record)];
  if (heldId !== id || heldKind !== kind) throw badView(`a link or page names the ${kind} of ${id}, and the line it points at holds another record`);
  return { seq, record };
}

/** @returns {object} the stand-in of the message `id` a link or page names @throws {ViewNotRead} where it is no message's id */
export const standInNamed = ({ id }) => standInFor(asView(() => BoardId.parse(id), 'a page names a message by its id'));

/** What `read` gives of a view's text; where it refuses, the view is none the forwarder published, as `rule` says. */
export function asView(read, rule) {
  try {
    return read();
  } catch (error) {
    if (error instanceof BoardRefusal) throw badView(`${rule}, and this is not`);
    throw error;
  }
}

/** @param {string} text a record's link @returns {{ commit: number, at: number, length: number, from?: MemberId, to?: MemberId }} where the record sits, and whom its message is between, each where the link says */
export function parsePointer(text) {
  const rule = 'a link says where a record sits and whom its message is between, as commit.at.length:from:to';
  const [, commit, at, length, from, to] = /^(\d+)\.(\d+)\.(\d+):([^:]*):([^:]*)$/.exec(text) ?? [];
  if (commit === undefined) throw badView(`${rule}, and this is not`);
  const member = (id) => (id === '' ? undefined : asView(() => MemberId.parse(id), rule));
  return { commit: wholeNumber(Number(commit), 'commit'), at: wholeNumber(Number(at), 'at'), length: wholeNumber(Number(length), 'length'), from: member(from), to: member(to) };
}

/** @param {string} text a head's text @returns {typeof NO_HEAD} */
export function parseHead(text) {
  const plain = parsedView(text, ['unread', 'unacknowledged']);
  return { commit: plain.commit, unread: idList(plain.unread), unacknowledged: idList(plain.unacknowledged) };
}

/** @param {string} text a refusal's text @returns {{ commit: number, code: string, why: string, ofOneMessage: boolean }} */
export function parseRefusal(text) {
  const plain = parsedView(text, ['code', 'why', 'ofOneMessage']);
  if (typeof plain.code !== 'string' || typeof plain.why !== 'string') throw badView(`a refusal holds a code and a why, as text, and this does not`);
  if (typeof plain.ofOneMessage !== 'boolean') throw badView(`a refusal says whether it is of one message as true or false, and this does not`);
  return { commit: plain.commit, code: plain.code, why: plain.why, ofOneMessage: plain.ofOneMessage };
}

/** @param {string} text a page's text @returns {{ commit: number, entries: { seq: number, id: string, kind: string, commit: number, at: number, length: number }[] }} */
export function parsePage(text) {
  const plain = parsedView(text, ['entries']);
  if (!Array.isArray(plain.entries)) throw badView(`a page's entries are a list, and these are not`);
  return { commit: plain.commit, entries: plain.entries.map(pageEntry) };
}

/**
 * @param {string | undefined} text the mark's text, undefined for none
 * @returns {{ commit: number, token?: string, board?: string, next?: { commit: number, token: string } }} the commit it
 *   names, the record's token for it and the board where it says them, and the commit it says is being published
 */
export function parseMark(text) {
  if (text === undefined) return NO_MARK;
  const { commit, token, board, next } = parsedView(text, []);
  const tokens = Object.fromEntries(Object.entries({ token, board }).filter(([, each]) => each !== undefined));
  if (Object.values(tokens).some((each) => typeof each !== 'string')) throw badView(`a mark's tokens are text, and these are not`);
  return { commit, ...tokens, ...(next === undefined ? {} : { next: nextOf(next) }) };
}

/**
 * @param {string[]} names the names a member's heads folder holds
 * @param {number} commit
 * @returns {string | undefined} the name of the member's newest head at or before `commit`; undefined for none
 */
export function headAt(names, commit) {
  return wholeNumbersAmong(names).filter((each) => each <= commit).map(String).at(-1);
}

/**
 * @param {string[]} names the names a member's heads folder holds
 * @param {number} commit a commit the mark covers
 * @returns {string[]} the heads no reader through a mark at or after `commit` reads: those older than the head at it
 */
export function headsBefore(names, commit) {
  const kept = Number(headAt(names, commit) ?? 0);
  return wholeNumbersAmong(names).filter((each) => each < kept).map(String);
}

/**
 * @param {string[]} names the names a source's folder holds
 * @param {number} after a place in the source's kind of record, 0 for its start
 * @returns {number[]} the pages, by their first place, that can hold a record after `after`, in order
 */
export function pagesFrom(names, after) {
  const firsts = wholeNumbersAmong(names);
  const start = Math.max(0, firsts.findLastIndex((first) => first <= after));
  return firsts.slice(start);
}

/** @param {string[]} names @returns {number[]} the names that are whole numbers, as numbers, in order */
function wholeNumbersAmong(names) {
  return names.filter((name) => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b);
}

function nextOf(next) {
  if (next === null || typeof next !== 'object' || typeof next.token !== 'string') throw badView(`a mark's next commit names a commit and its token, and this does not`);
  return { commit: wholeNumber(next.commit, 'next commit'), token: next.token };
}

const isRecordKind = (kind) => kind === 'post' || isFactKey(kind);

function pageEntry(entry) {
  if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string' || !isRecordKind(entry.kind)) throw badView(`a page's pointer names a message and a kind of record, and this does not`);
  const [seq, commit, at, length] = ['seq', 'commit', 'at', 'length'].map((name) => wholeNumber(entry[name], name));
  return { seq, id: entry.id, kind: entry.kind, commit, at, length };
}

/** A view's text parsed, holding a commit and each of `fields`. */
function parsedView(text, fields) {
  const plain = parsedJson(text);
  const missing = ['commit', ...fields].filter((field) => plain === null || typeof plain !== 'object' || !(field in plain));
  if (missing.length > 0) throw badView(`a view holds commit${fields.map((field) => `, ${field}`).join('')}; this one lacks ${missing.join(', ')}`);
  wholeNumber(plain.commit, 'commit');
  return plain;
}

function parsedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw badView('a view is JSON, and this is not');
  }
}

function wholeNumber(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw badView(`a view's ${name} is a whole number, and this is not`);
  return value;
}

function idList(value) {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) throw badView(`a head's ids are a list of ids, and these are not`);
  return value;
}

/**
 * A view of the board that is lost, or holds what the forwarder did not publish, met by a read: a
 * `bad-record` refusal, which a read that only waits for the forwarder's decision takes as nothing
 * decided yet (`unlessTheViewsCannotBeRead` in the adapter), as the forwarder decides from the record
 * and publishes the view again. A view this process may not read is another kind (`unreadableView`),
 * which no publication repairs.
 */
export class ViewNotRead extends BoardRefusal {}

/**
 * @returns {ViewNotRead} `bad-record`, for a view of the board that is lost, or holds what the
 *   forwarder did not publish, saying that the forwarder publishes it again from the record, where
 *   the record still holds what it names. `why`
 *   quotes nothing the view holds, since whoever asked may not be one who may read it
 */
export function badView(why) {
  return new ViewNotRead('bad-record', `the board's views hold what the forwarder did not publish: ${why}. The forwarder checks the views against the board's record and publishes such a view again from what the record holds; ask again once it has. Where the record no longer holds what the view names, as where a row was removed from it by hand, the forwarder does not publish it again and asking again gives this answer, so tell whoever runs the board`);
}

/**
 * @returns {BoardRefusal} `bad-record`, for a view of the board this process may not read, as one whose
 *   mode or folder keeps it out. Nobody's publication changes that, so it is not a `ViewNotRead`, and
 *   every read refuses it, a read that only waits for the forwarder included.
 */
export function unreadableView(why) {
  return new BoardRefusal('bad-record', `a view of the board cannot be read by this process: ${why}`);
}

/** What a file system answers where a folder or a file went away, or gave way to something of another kind, under a write; macOS answers `EINVAL` to a link into a folder as it is removed. */
const TAKEN_AWAY_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'EEXIST', 'ENOTEMPTY', 'EINVAL', 'ELOOP']);

/**
 * What a failure met while the forwarder writes the views comes to. A view lost under the write, as
 * where a folder the views are written in is removed by hand, or any part of it, is a view lost like any other: the
 * record still holds it, so every view is set aside and published again from the first commit. Views
 * something keeps taking away are refused in the end, as a record's place is that nothing lands in
 * (`MAX_COMMIT_TRIES` in `owned-record.mjs`). Any other failure is the work's own, such as a full
 * disk or a folder this process may not write: it says nothing of the views there, and setting them
 * aside would take from members what they can still read.
 *
 * @param {unknown} error what the write failed with
 * @param {{ roots: string[], tries: number, most: number }} met the folders the views are written in; how many times in a
 *   row, this one included, the views were lost under the write; and the most times they may be
 * @returns {'publish-again' | 'kept-away' | 'not-a-loss'}
 */
export function failedWriteComesTo(error, { roots, tries, most }) {
  if (!(error instanceof ViewNotRead || roots.some((root) => isOfAPlaceTakenAway(error, root)))) return 'not-a-loss';
  return tries < most ? 'publish-again' : 'kept-away';
}

function isOfAPlaceTakenAway(error, root) {
  const isInViews = (place) => typeof place === 'string' && (place === root || place.startsWith(`${root}${path.sep}`));
  return TAKEN_AWAY_CODES.has(error?.code) && (isInViews(error.path) || isInViews(error.dest));
}
