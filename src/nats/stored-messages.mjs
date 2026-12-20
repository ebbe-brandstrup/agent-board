/**
 * Direct reads of a stream's or a bucket's stored messages: the last on a subject, the first on a
 * filter from a sequence, and the last on each subject a filter matches.
 */

/** @returns {Promise<object | null>} the last message on `subject` in `stream`; null where it holds none */
export function lastOn(jsm, stream, subject) {
  return jsm.direct.getMessage(stream, { last_by_subj: subject });
}

/** @returns {Promise<object | null>} the first message on `filter` in `stream` from the sequence `seq` on; null where it holds none */
export function firstFrom(jsm, stream, filter, seq) {
  return jsm.direct.getMessage(stream, { next_by_subj: filter, seq });
}

/** The last message on each subject `filter` matches in `stream`, which the library asks of many replies. */
export async function lastMessages(jsm, stream, filter) {
  const found = [];
  for await (const message of await jsm.direct.getLastMessagesFor(stream, { multi_last: [filter] })) found.push(message);
  return found;
}
