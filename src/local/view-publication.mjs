import { entryName, placedName } from './thread-views.mjs';
import { commitLine, linkName, PAGE_SIZE } from './views.mjs';

/**
 * What the forwarder publishes of one commit of the local record, as the text of each view, in the
 * form `views.mjs` states and reads back.
 */

/** @param {{ commit: number, at: number, length: number, from?: import('../member-id.mjs').MemberId, to?: import('../member-id.mjs').MemberId }} where @returns {string} the text of a link saying where a record sits and whom its message is between, each where it is known */
export function pointerText({ commit, at, length, from = '', to = '' }) {
  return `${commit}.${at}.${length}:${from}:${to}`;
}

/**
 * The views a publication of one commit writes, in the order it writes them: what a reference
 * names is written before the reference.
 *
 * @param {import('./record-reads.mjs').PublishedCommit} rows what the commit changed, as the record's
 *   `publication` reads it
 * @returns {{ commit: { number: number, text: string }, links: { name: string, target: string }[],
 *   pointers: Map<string, { commit: number, at: number, length: number }>, pages: { source: object, page: number }[],
 *   heads: { member: object, text: string }[], threads: { member: object, name: string, text: string }[], joined: { thread: object, name: string }[], refusals: { owner: object, request: string, text: string }[] }}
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
    threads: rows.threads.map(({ member, label, text: entry }) => ({ member, name: entryName(rows.commit, label), text: entry })),
    joined: rows.joined.map((post) => ({ thread: post.thread, name: placedName(post) })),
    refusals: refusalsOf(rows),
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
 * The commit file's text, the line that says the commit (`commitLine`), then a line for each post and then each fact, and each record with where its
 * line sits, counted in bytes. A record's text goes in as the record holds it, which is JSON. A
 * record without a text, as one that cannot be read, has no line and sits nowhere.
 */
function placedRecords(rows) {
  const first = commitLine(rows);
  const lines = [first];
  const placed = [];
  let at = Buffer.byteLength(first) + 1;
  for (const row of [...rows.posts, ...rows.facts]) {
    if (row.text === undefined) {
      placed.push({ ...row, where: { commit: row.commit, at: 0, length: 0 } });
      continue;
    }
    const line = `{"seq":${row.seq},"record":${row.text}}`;
    const length = Buffer.byteLength(line);
    placed.push({ ...row, where: { commit: row.commit, at, length } });
    lines.push(line);
    at += length + 1;
  }
  return { text: lines.map((line) => `${line}\n`).join(''), placed };
}

/**
 * @param {{ commit: number, token: string, board: string, next?: { commit: number, token: string } }} mark a commit of the
 *   record's history with the record's token for it (`commitToken`), the token the record was made with,
 *   and the commit whose views are being written past it, with its token, where one is
 * @returns {string} the text of the publication mark saying so
 */
export function markText({ commit, token, board, next }) {
  return viewText({ commit, token, board, ...(next === undefined ? {} : { next }) });
}

/** A page's pointer to a record, its fields in the one order every page is written in. */
const pageEntryOf = ({ seq, id, kind, commit, at, length }) => ({ seq, id, kind, commit, at, length });

function linksOf(placed) {
  return placed.map(({ id, kind, where, sender, recipient }) => ({ name: linkName(id, kind), target: pointerText({ ...where, from: sender, to: recipient }) }));
}

/** The pages of each source the records belong to that hold them, each once; a record is in no source of a member it does not name, or in which it has no place. */
function pagesHolding(placed) {
  const pages = new Map();
  for (const record of placed) {
    const records = record.kind === 'post' ? 'posts' : 'facts';
    for (const of of ['sender', 'recipient']) {
      if (record[of] === undefined || record.ordinals[of] === undefined) continue;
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
  return rows.refusals.map(({ owner, request, commit, code, why, ofOneMessage }) => ({ owner, request, text: viewText({ commit, code, why, ofOneMessage }) }));
}

function viewText(view) {
  return JSON.stringify(view);
}
