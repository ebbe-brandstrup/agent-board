import { CARRIED_FIELDS } from '../records.mjs';

/** The kind of a message's row, the kind of its record, beside the kinds of fact a fact's row names. */
export const MESSAGE_KIND = 'post';

/**
 * The recorder's table rows, derived from the board's records alone. Every row names its `kind`:
 * `MESSAGE_KIND` for a message, its kind for a fact, by which the view and the spans tell them apart.
 *
 * @typedef {{ kind: 'post', id: string, place: number, thread: string, sender: string, recipient: string, replyTo: string | null,
 *   verifiedBy: string, at: string, text: string }} MessageRow one post; `place` is its place in the
 *   board's order of posts, which orders a thread as the board took it, whatever the clocks that
 *   wrote `at` said
 * @typedef {{ id: string, message: string, kind: string, by: string, at: string } & Record<string, string | null>} FactRow
 *   one fact about a post, by its id, its message's id and its kind, with each field some kind of fact
 *   carries (`CARRIED_FIELDS`), none where its kind carries no such field or the fact did not know it
 */

/**
 * @param {Iterable<import('../adapter.mjs').ListedPost | import('../records.mjs').Fact>} records as the
 *   board's `records` gives them
 * @returns {{ messages: MessageRow[], facts: FactRow[] }} a row for each post and each fact, in the
 *   order given, one for a record given more than once
 * @throws {TypeError} for a post given without its place, which the board's `records` gives every post
 */
export function rowsOf(records) {
  const messages = new Map();
  const facts = new Map();
  for (const record of records) {
    if (record.kind === MESSAGE_KIND) messages.set(record.id.toString(), messageRow(record));
    else facts.set(record.id, factRow(record));
  }
  return { messages: [...messages.values()], facts: [...facts.values()] };
}

function messageRow({ id, place, thread, from, to, replyTo, verifiedBy, at, text }) {
  if (!Number.isSafeInteger(place)) throw new TypeError(`the post ${id} was given without its place in the board's order, which the board's records give every post`);
  return { kind: MESSAGE_KIND, id: id.toString(), place, thread: thread.toString(), sender: from.toString(), recipient: to.toString(), replyTo: replyTo?.toString() ?? null, verifiedBy, at, text };
}

function factRow(record) {
  const { id, about, fact, by, at } = record;
  const carried = Object.fromEntries(CARRIED_FIELDS.map((field) => [field, record[field] ?? null]));
  return { id, message: about.toString(), kind: fact, by: by.toString(), at, ...carried };
}
