import { BoardRefusal } from '../refusal.mjs';
import { memberRecordAsTheForwarderReadsIt } from './member-records.mjs';
import { appendInCommits } from './outcome-commits.mjs';
import { wakeRecordAsRead } from './wake-records.mjs';

/**
 * What the local board answers of the messages its forwarder follows until each has an outcome, and
 * where it appends their undeliverable facts: the store `undeliverableDecided` takes.
 *
 * A message is read from its row's address columns and its delivered fact, never its post's text, so
 * a post whose text cannot be read gets its fact as any other. One whose recipient or delivered fact
 * cannot be read gets none, and the pass says why.
 *
 * @param {object} board
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} board.folder
 * @param {import('./record-writes.mjs').RecordWriter & import('./record-reads.mjs').RecordStore} board.record
 *   the record, open for writing
 * @param {import('../forwarder/faults-said.mjs').SayFault} board.sayFault
 * @returns {import('../forwarder/undeliverable-pass.mjs').UndeliverableStore}
 */
export function localUndeliverableStore({ folder, record, sayFault }) {
  return {
    postedSince: async (after = 0) => {
      const { posts, last } = record.postedSince(after);
      return { messages: posts.filter(({ to }) => to !== undefined), cursor: last };
    },
    deliveryOf: async ({ id }) => deliveryOf(record, id),
    outcomeFactsOf: async ({ id }) => record.facts(id),
    memberRecordOf: (member) => readOrWhy(() => memberRecordAsTheForwarderReadsIt(folder, member)),
    wakeRecordOf: (member) => readOrWhy(() => wakeRecordAsRead(folder, member)),
    append: (decided, progressed) => appendInCommits(record, decided.map(({ fact }) => fact), { sayFault, progressed }),
  };
}

/** When the message was delivered, as its delivered fact says, or why the record holds none it can read. */
function deliveryOf(record, id) {
  try {
    const { delivered } = record.facts(id);
    return delivered === undefined ? { unreadable: `the record holds the post ${id} and no delivered fact of it` } : { at: delivered };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { unreadable: error.message };
  }
}

/** What `read` gives, or why it failed where it threw. */
async function readOrWhy(read) {
  try {
    return await read();
  } catch (error) {
    return { unreadable: error?.message ?? String(error) };
  }
}
