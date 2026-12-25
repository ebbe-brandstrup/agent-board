import { appendInCommits } from './outcome-commits.mjs';

/**
 * The local board's unread messages as its forwarder returns them: the store `returnedToSenders` takes.
 *
 * A message is read from its row's address columns, never its post's text, so one whose text cannot be
 * read is returned as any other. Recording a returned fact takes its message off the unread ones in the
 * same transaction (`record-schema.mjs`).
 *
 * @param {object} board
 * @param {import('./record-writes.mjs').RecordWriter & import('./record-reads.mjs').RecordStore} board.record
 *   the record, open for writing
 * @param {import('../forwarder/faults-said.mjs').SayFault} board.sayFault
 * @returns {import('../forwarder/returning.mjs').ReturnStore}
 */
export function localReturnStore({ record, sayFault }) {
  return {
    unreadOf: async (members, progressed) => {
      const unread = [];
      for (const member of members) {
        for (const id of record.unreadTo(member)) unread.push({ id, to: member });
        await progressed();
      }
      return unread;
    },
    append: (decided, progressed) => appendInCommits(record, decided.map(({ fact }) => fact), { sayFault, progressed }),
  };
}
