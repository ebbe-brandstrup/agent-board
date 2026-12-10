/**
 * The recorder's table rows, derived from the board's records alone.
 *
 * @typedef {{ id: string, thread: string, sender: string, recipient: string, replyTo: string | null,
 *   verifiedBy: string, at: string, text: string }} MessageRow one post
 * @typedef {{ message: string, kind: string, by: string, at: string }} FactRow one fact about a post
 */

/**
 * @param {Iterable<import('../records.mjs').Post | import('../records.mjs').Fact>} records
 * @returns {{ messages: MessageRow[], facts: FactRow[] }} a row for each post and each fact, in the
 *   order given, one for a record given more than once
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

function messageRow({ id, thread, from, to, replyTo, verifiedBy, at, text }) {
  return { id: id.toString(), thread: thread.toString(), sender: from.toString(), recipient: to.toString(), replyTo: replyTo?.toString() ?? null, verifiedBy, at, text };
}

function factRow({ about, fact, by, at }) {
  return { message: about.toString(), kind: fact, by: by.toString(), at };
}
