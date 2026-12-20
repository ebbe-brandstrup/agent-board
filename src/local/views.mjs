import { FACT_KINDS, recordFromJson } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';

/**
 * The local board's views, as values: what the forwarder publishes from one commit of the record,
 * and the text each view is kept as. Every view is a function of the record at its commit, and
 * carries the number of that commit.
 *
 * - A commit file holds the posts and then the facts the commit recorded, one line each, with each
 *   record's place in the record (`seq`) and its text as the record holds it. It is named by the
 *   commit and written once.
 * - A record's link, named by its message's id and its kind (`linkName`), says where in a commit
 *   file the record sits (`pointerText`): the commit and the record's line, as a byte offset and
 *   length, so a reader reads that line alone. Each is written once.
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
 *   only where the mark covers its commit, so it reads the board as of that one commit.
 */

/** How many pointers one page of a source holds. */
export const PAGE_SIZE = 500;

/** The mark of a board nothing has been published for, which covers no commit. */
export const NO_MARK = Object.freeze({ commit: 0 });

/** The head of a member no commit has changed. */
export const NO_HEAD = Object.freeze({ commit: 0, unread: Object.freeze([]), unacknowledged: Object.freeze([]) });

/** The kinds of record a message has: its post, and each kind of fact about it. */
export const RECORD_KINDS = Object.freeze(['post', ...FACT_KINDS]);

/** @param {{ toString: () => string }} id a message's id @param {string} kind one of `RECORD_KINDS` @returns {string} the name of the record's link */
export function linkName(id, kind) {
  return `${id}.${kind}`;
}

/** @param {{ commit: number, at: number, length: number }} where @returns {string} the text of a link saying where a record sits */
export function pointerText({ commit, at, length }) {
  return `${commit}.${at}.${length}`;
}

/**
 * The views a publication of one commit writes, in the order it writes them: what a reference
 * names is written before the reference, and the mark last.
 *
 * @param {import('./record-reads.mjs').PublishedCommit} rows what the commit changed, as the record's
 *   `publication` reads it
 * @returns {{ commit: { number: number, text: string }, links: { name: string, target: string }[],
 *   pointers: Map<string, { commit: number, at: number, length: number }>, pages: { source: object, page: number }[],
 *   heads: { member: object, text: string }[], refusals: { owner: object, request: string, text: string }[], mark: string }}
 *   `pointers` says where each record sits in the commit's file, by its link's name; `pages`, the pages
 *   of the sources that hold the commit's records, which `pageOf` makes from the record
 */
export function publicationOf(rows) {
  const { text, placed } = placedRecords(rows);
  return {
    commit: { number: rows.commit, text },
    links: linksOf(placed),
    pointers: new Map(placed.map(({ id, kind, where }) => [linkName(id, kind), where])),
    pages: pagesHolding(placed),
    heads: headsOf(rows),
    refusals: refusalsOf(rows),
    mark: markText(rows.commit, rows.token),
  };
}

/**
 * A page of a source: its records in place order, each a pointer to where it sits in its commit's
 * file, named by its first record's place in the record and carrying the commit of its last, the
 * commit whose publication last changed it.
 *
 * @param {{ seq: number, id: string, kind: string, commit: number, at: number, length: number }[]} entries at least one
 * @returns {{ first: number, commit: number, text: string }}
 */
export function pageOf(entries) {
  const commit = entries.at(-1).commit;
  return { first: entries[0].seq, commit, text: viewText({ commit, entries: entries.map(pageEntryOf) }) };
}

/**
 * The commit file's text, a line for each post and then each fact, and each record with where its
 * line sits, counted in bytes. A record's text goes in as the record holds it, which is JSON.
 */
function placedRecords(rows) {
  const lines = [];
  const placed = [];
  let at = 0;
  for (const row of [...rows.posts, ...rows.facts]) {
    const line = `{"seq":${row.seq},"record":${row.text}}`;
    const length = Buffer.byteLength(line);
    placed.push({ ...row, where: { commit: rows.commit, at, length } });
    lines.push(line);
    at += length + 1;
  }
  return { text: lines.map((line) => `${line}\n`).join(''), placed };
}

/**
 * @param {number} commit
 * @param {string} token the record's token for the commit (`commitToken`)
 * @param {{ commit: number, token: string }} [next] the commit whose views are being written past
 *   it, with its token, where the mark says one is
 * @returns {string} the text of a publication mark naming `commit` of the record's history
 */
export function markText(commit, token, next) {
  return viewText({ commit, token, ...(next === undefined ? {} : { next }) });
}

/**
 * Whether the views describe the record's history. The mark vouches for every view there is: for the
 * views up to the commit it names, by that commit's token, and for the views past it, which only a
 * publication of the next commit writes, by the token of the commit it says is being published
 * (`next`). The views describe the record only where each token the mark gives is the record's for
 * its commit. A mark naming commit 0 gives the token the record was made with, and vouches for no
 * views but those of the commit it announces. A mark without a token, with another token, or naming a
 * commit the record does not hold describes another history: one of a copy of the record taken
 * earlier and put back under views published from a later one, or one of a record that was removed,
 * the new one made in its place holding none of its tokens.
 *
 * @param {{ commit: number, token?: string, next?: { commit: number, token: string } }} mark
 * @param {(commit: number) => string | undefined} tokenOf the record's token for a commit; undefined
 *   where it holds none
 * @returns {boolean}
 */
export function describesTheRecord(mark, tokenOf) {
  const vouched = ({ commit, token }) => token !== undefined && token === tokenOf(commit);
  return vouched(mark) && (mark.next === undefined || vouched(mark.next));
}

/** A page's pointer to a record, its fields in the one order every page is written in. */
const pageEntryOf = ({ seq, id, kind, commit, at, length }) => ({ seq, id, kind, commit, at, length });

function linksOf(placed) {
  return placed.map(({ id, kind, where }) => ({ name: linkName(id, kind), target: pointerText(where) }));
}

/** The pages of each source the records belong to that hold them, each once. */
function pagesHolding(placed) {
  const pages = new Map();
  for (const record of placed) {
    const records = record.kind === 'post' ? 'posts' : 'facts';
    for (const of of ['sender', 'recipient']) {
      const source = { records, of, member: record[of] };
      const page = Math.floor(record.ordinals[of] / PAGE_SIZE);
      pages.set(`${records} ${of} ${source.member} ${page}`, { source, page });
    }
  }
  return [...pages.values()];
}

function headsOf(rows) {
  return rows.heads.map(({ member, unread, unacknowledged }) => ({ member, text: viewText({ commit: rows.commit, unread, unacknowledged }) }));
}

function refusalsOf(rows) {
  return rows.refusals.map(({ owner, request, code, why, ofOneMessage }) => ({ owner, request, text: viewText({ commit: rows.commit, code, why, ofOneMessage }) }));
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

/**
 * The record a commit file's line holds, where it is the record of kind `kind` of message `id`.
 *
 * @param {string} text one line of a commit file
 * @param {{ id: string, kind: string }} named what the link or page that pointed here says it holds
 * @returns {{ seq: number, record: object }}
 * @throws {BoardRefusal} `bad-record` where the line is not a record's, or holds another record
 */
export function recordInLine(text, { id, kind }) {
  const plain = parsedJson(text);
  const read = { seq: wholeNumber(plain?.seq, 'seq'), record: recordFromJson(plain.record) };
  const [heldId, heldKind] = read.record.kind === 'post' ? [read.record.id.toString(), 'post'] : [read.record.about.toString(), read.record.fact];
  if (heldId !== id || heldKind !== kind) throw badView(`a link or page names ${kind} of ${id}, and the line it points at holds ${heldKind} of ${heldId}`);
  return read;
}

/** @param {string} text a record's link @returns {{ commit: number, at: number, length: number }} where the record sits */
export function parsePointer(text) {
  const parts = text.split('.');
  if (parts.length !== 3 || !parts.every((part) => /^\d+$/.test(part))) throw badView(`a link says where a record sits as commit.at.length, not ${JSON.stringify(text)}`);
  const [commit, at, length] = parts.map(Number);
  return { commit: wholeNumber(commit, 'commit'), at: wholeNumber(at, 'at'), length: wholeNumber(length, 'length') };
}

/** @param {string} text a head's text @returns {typeof NO_HEAD} */
export function parseHead(text) {
  const plain = parsedView(text, ['unread', 'unacknowledged']);
  return { commit: plain.commit, unread: idList(plain.unread), unacknowledged: idList(plain.unacknowledged) };
}

/** @param {string} text a refusal's text @returns {{ commit: number, code: string, why: string, ofOneMessage: boolean }} */
export function parseRefusal(text) {
  const plain = parsedView(text, ['code', 'why', 'ofOneMessage']);
  if (typeof plain.code !== 'string' || typeof plain.why !== 'string') throw badView(`a refusal holds a code and a why, as text, not ${JSON.stringify([plain.code, plain.why])}`);
  if (typeof plain.ofOneMessage !== 'boolean') throw badView(`a refusal says whether it is of one message as true or false, not ${JSON.stringify(plain.ofOneMessage)}`);
  return { commit: plain.commit, code: plain.code, why: plain.why, ofOneMessage: plain.ofOneMessage };
}

/** @param {string} text a page's text @returns {{ commit: number, entries: { seq: number, id: string, kind: string, commit: number, at: number, length: number }[] }} */
export function parsePage(text) {
  const plain = parsedView(text, ['entries']);
  if (!Array.isArray(plain.entries)) throw badView(`a page's entries are a list, not ${JSON.stringify(plain.entries)}`);
  return { commit: plain.commit, entries: plain.entries.map(pageEntry) };
}

/**
 * @param {string | undefined} text the mark's text, undefined for none
 * @returns {{ commit: number, token?: string, next?: { commit: number, token: string } }} the commit it
 *   names, the record's token for it where it says one, and the commit it says is being published
 */
export function parseMark(text) {
  if (text === undefined) return NO_MARK;
  const { commit, token, next } = parsedView(text, []);
  if (token !== undefined && typeof token !== 'string') throw badView(`a mark's token is text, not ${JSON.stringify(token)}`);
  const announced = next === undefined ? {} : { next: nextOf(next) };
  return token === undefined ? { commit, ...announced } : { commit, token, ...announced };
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
  if (next === null || typeof next !== 'object' || typeof next.token !== 'string') throw badView(`a mark's next commit names a commit and its token, not ${JSON.stringify(next)}`);
  return { commit: wholeNumber(next.commit, 'next commit'), token: next.token };
}

function pageEntry(entry) {
  if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string' || !RECORD_KINDS.includes(entry.kind)) throw badView(`a page's pointer names a message and a kind of record, not ${JSON.stringify(entry)}`);
  const [seq, commit, at, length] = ['seq', 'commit', 'at', 'length'].map((name) => wholeNumber(entry[name], name));
  return { seq, id: entry.id, kind: entry.kind, commit, at, length };
}

function viewText(view) {
  return JSON.stringify(view);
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
  } catch (error) {
    throw badView(`a view is JSON: ${error.message}`);
  }
}

function wholeNumber(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw badView(`a view's ${name} is a whole number, not ${JSON.stringify(value)}`);
  return value;
}

function idList(value) {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) throw badView(`a head's ids are a list of ids, not ${JSON.stringify(value)}`);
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
 *   forwarder did not publish, saying that the forwarder publishes it again from the record
 */
export function badView(why) {
  return new ViewNotRead('bad-record', `the board's views hold what the forwarder did not publish: ${why}. The forwarder checks the views against the board's record and publishes such a view again; ask again once it has`);
}

/**
 * @returns {BoardRefusal} `bad-record`, for a view of the board this process may not read, as one whose
 *   mode or folder keeps it out. Nobody's publication changes that, so it is not a `ViewNotRead`, and
 *   every read refuses it, a read that only waits for the forwarder included.
 */
export function unreadableView(why) {
  return new BoardRefusal('bad-record', `a view of the board cannot be read by this process: ${why}`);
}
