/**
 * The recorder's table rows, derived from the board's records alone.
 *
 * @typedef {{ id: string, place: number, thread: string, sender: string, recipient: string, replyTo: string | null,
 *   verifiedBy: string, at: string, text: string }} MessageRow one post; `place` is its place in the
 *   board's order of posts, which orders a thread as the board took it, whatever the clocks that
 *   wrote `at` said
 * @typedef {{ message: string, kind: string, by: string, at: string }} FactRow one fact about a post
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
    if (record.kind === 'post') messages.set(record.id.toString(), messageRow(record));
    else facts.set(record.id, factRow(record));
  }
  return { messages: [...messages.values()], facts: [...facts.values()] };
}

function messageRow({ id, place, thread, from, to, replyTo, verifiedBy, at, text }) {
  if (!Number.isSafeInteger(place)) throw new TypeError(`the post ${id} was given without its place in the board's order, which the board's records give every post`);
  return { id: id.toString(), place, thread: thread.toString(), sender: from.toString(), recipient: to.toString(), replyTo: replyTo?.toString() ?? null, verifiedBy, at, text };
}

function factRow({ about, fact, by, at }) {
  return { message: about.toString(), kind: fact, by: by.toString(), at };
}
