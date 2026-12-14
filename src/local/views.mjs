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
 *   commit. A page is named by the place of its first record and holds `PAGE_SIZE` pointers; only a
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
 * @param {import('./record-store.mjs').PublishedCommit} rows what the commit changed, as the record's
 *   `publication` reads it
 * @param {Map<string, { first: number, entries: object[] } | undefined>} lastPages the last page of
 *   each source `sourcesOf` names, by its key, undefined for a source with none
 * @returns {{ commit: { number: number, text: string }, links: { name: string, target: string }[],
 *   pages: { source: object, first: number, text: string }[], heads: { member: object, text: string }[],
 *   refusals: { owner: object, request: string, text: string }[], mark: string }}
 */
export function publicationOf(rows, lastPages) {
  const { text, placed } = placedRecords(rows);
  return {
    commit: { number: rows.commit, text },
    links: linksOf(placed),
    pages: pagesOf(rows.commit, placed, lastPages),
    heads: headsOf(rows),
    refusals: refusalsOf(rows),
    mark: viewText({ commit: rows.commit }),
  };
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

function linksOf(placed) {
  return placed.map(({ id, kind, where }) => ({ name: linkName(id, kind), target: pointerText(where) }));
}

/** Each page that changes once the records are added to the sources they belong to. */
function pagesOf(commit, placed, lastPages) {
  return sourcesOf(placed, ({ id, kind, seq, where }) => ({ seq, id, kind, ...where })).flatMap(({ key, source, entries }) =>
    pagesAppended(lastPages.get(key), entries).map(({ first, entries: held }) => ({ source, first, text: viewText({ commit, entries: held }) })));
}

function headsOf(rows) {
  return rows.heads.map(({ member, unread, unacknowledged }) => ({ member, text: viewText({ commit: rows.commit, unread, unacknowledged }) }));
}

function refusalsOf(rows) {
  return rows.refusals.map(({ owner, request, code, why }) => ({ owner, request, text: viewText({ commit: rows.commit, code, why }) }));
}

/**
 * Each source of members' records the records belong to, by a key that names it within one
 * publication: a post to its sender's and its recipient's posts, a fact to its message's sender's
 * and recipient's facts. With `entryOf`, each source carries the entries `entryOf` makes of its
 * records, in record order.
 *
 * @param {{ kind: string, sender: object, recipient: object }[]} records
 * @param {(record: object) => object} [entryOf]
 * @returns {{ key: string, source: { records: 'posts' | 'facts', of: 'sender' | 'recipient', member: object }, entries: object[] }[]}
 */
export function sourcesOf(records, entryOf = () => undefined) {
  const sources = new Map();
  const add = (source, entry) => {
    const key = `${source.records} ${source.of} ${source.member}`;
    if (!sources.has(key)) sources.set(key, { key, source, entries: [] });
    if (entry !== undefined) sources.get(key).entries.push(entry);
  };
  for (const record of records) {
    const records = record.kind === 'post' ? 'posts' : 'facts';
    const entry = entryOf(record);
    add({ records, of: 'sender', member: record.sender }, entry);
    add({ records, of: 'recipient', member: record.recipient }, entry);
  }
  return [...sources.values()];
}

/**
 * The pages a source holds once `entries` are added to it: its last page filled, then new pages,
 * each named by the place of its first entry. An entry the last page holds already, or one before
 * it, is not added again.
 *
 * @param {{ first: number, entries: { seq: number }[] } | undefined} last the source's last page, undefined for none
 * @param {{ seq: number }[]} entries in record order
 * @returns {{ first: number, entries: object[] }[]} only the pages that change
 */
export function pagesAppended(last, entries) {
  const held = last?.entries ?? [];
  const after = held.at(-1)?.seq ?? 0;
  const added = entries.filter(({ seq }) => seq > after);
  if (added.length === 0) return [];
  const pages = [];
  let page = last === undefined ? { first: added[0].seq, entries: [] } : { first: last.first, entries: [...held] };
  for (const entry of added) {
    if (page.entries.length === PAGE_SIZE) {
      pages.push(page);
      page = { first: entry.seq, entries: [] };
    }
    page.entries.push(entry);
  }
  pages.push(page);
  return pages.filter((each) => each.first !== last?.first || each.entries.length > held.length);
}

/**
 * @param {string | undefined} written a page's or the mark's text as published, undefined for none
 * @param {number} commit the commit a view about to replace it was derived from
 * @returns {boolean} whether the view about to replace it is from a later commit
 */
export function isLaterThan(written, commit) {
  return written === undefined || parsedView(written, []).commit < commit;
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

/** @param {string} text a refusal's text @returns {{ commit: number, code: string, why: string }} */
export function parseRefusal(text) {
  const plain = parsedView(text, ['code', 'why']);
  if (typeof plain.code !== 'string' || typeof plain.why !== 'string') throw badView(`a refusal holds a code and a why, as text, not ${JSON.stringify([plain.code, plain.why])}`);
  return { commit: plain.commit, code: plain.code, why: plain.why };
}

/** @param {string} text a page's text @returns {{ commit: number, entries: { seq: number, id: string, kind: string, commit: number, at: number, length: number }[] }} */
export function parsePage(text) {
  const plain = parsedView(text, ['entries']);
  if (!Array.isArray(plain.entries)) throw badView(`a page's entries are a list, not ${JSON.stringify(plain.entries)}`);
  return { commit: plain.commit, entries: plain.entries.map(pageEntry) };
}

/** @param {string | undefined} text the mark's text, undefined for none @returns {typeof NO_MARK} */
export function parseMark(text) {
  if (text === undefined) return NO_MARK;
  return { commit: parsedView(text, []).commit };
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

/** @returns {BoardRefusal} `bad-record`, for a view the forwarder did not publish */
export function badView(why) {
  return new BoardRefusal('bad-record', `the board's views hold what the forwarder did not publish: ${why}`);
}
