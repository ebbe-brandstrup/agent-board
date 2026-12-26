import { CARRIED_FIELDS } from '../records.mjs';

/** The kind of a message's row, the kind of its record, beside the kinds of fact a fact's row names. */
export const MESSAGE_KIND = 'post';

/**
 * The recorder's table rows, derived from the board's records alone. Every row names its `kind`:
 * `MESSAGE_KIND` for a message, its kind for a fact, by which the view and the spans tell them apart.
 *
 * @typedef {{ kind: 'post', id: string, place: number, thread: string, sender: string, recipient: string, replyTo: string | null,
 *   verifiedBy: string, recordedBy: string | null, project: string | null, effort: string | null, fields: string | null,
 *   attachments: string | null, filedBy: string | null, at: string, text: string }} MessageRow one post, `thread` the
 *   one it was posted in, which a later move does not change, and `fields` and `attachments` as JSON; `place` is
 *   its place in the board's order of posts, which orders a thread as the board took it, whatever the
 *   clocks that wrote `at` said
 * @typedef {{ id: string, message: string, kind: string, by: string, at: string, number: number | null } & Record<string, string | null>} FactRow
 *   one fact about a post, by its id, its message's id and its kind, with its number in its message's
 *   log where it can happen again, and each field some kind of fact carries (`CARRIED_FIELDS`), none
 *   where its kind carries no such field or the fact did not know it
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
    else facts.set(record.id.toString(), factRow(record));
  }
  return { messages: [...messages.values()], facts: [...facts.values()] };
}

function messageRow(post) {
  const { id, place, thread, from, to, verifiedBy, at, text } = post;
  if (!Number.isSafeInteger(place)) throw new TypeError(`the post ${id} was given without its place in the board's order, which the board's records give every post`);
  return {
    kind: MESSAGE_KIND, id: id.toString(), place, thread: thread.toString(), sender: from.toString(), recipient: to.toString(), replyTo: textOrNone(post.replyTo),
    verifiedBy, recordedBy: textOrNone(post.recordedBy), project: textOrNone(post.project), effort: textOrNone(post.effort),
    fields: jsonOrNone(post.fields), attachments: jsonOrNone(post.attachments), filedBy: textOrNone(post.filedBy), at, text,
  };
}

function factRow(record) {
  const { id, about, fact, by, at, number = null } = record;
  const carried = Object.fromEntries(CARRIED_FIELDS.map((field) => [field, textOrNone(record[field])]));
  return { id: id.toString(), message: about.toString(), kind: fact, by: by.toString(), at, number, ...carried };
}

function textOrNone(value) {
  return value?.toString() ?? null;
}

function jsonOrNone(value) {
  return value === undefined ? null : JSON.stringify(value);
}
