import { BUCKETS } from './layout.mjs';
import { isLive } from './stream-views.mjs';
import { SUBJECTS } from './subjects.mjs';
import { appendOutcome } from './undeliverable.mjs';
import { messageOfEntry, UNREAD_PREFIX } from './unread-entries.mjs';

/**
 * The NATS board's unread messages as its forwarder returns them: the store `returnedToSenders` takes.
 *
 * A message is read from its unread entry's key, never its text, so one whose text cannot be read is
 * returned as any other. The entry may stand for a message read or returned already, as one a forwarder
 * ended before removing does: no second fact is written of it, and the entry is removed.
 *
 * A message's fact is written before its entry is removed, so a forwarder that ends between the two leaves
 * an entry the next one finds, never a message off the list with no outcome.
 *
 * @param {object} client a forwarder's client
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault told of each entry whose key names no
 *   message, which is passed over
 * @returns {import('../forwarder/returning.mjs').ReturnStore}
 */
export function natsReturnStore(client, sayFault) {
  return {
    unreadOf: async (members, progressed) => {
      const entries = await client.list(`KV_${BUCKETS.unread}`, members.map((member) => `${UNREAD_PREFIX}${SUBJECTS.unreadOf(member)}`), { lastPerSubject: true, headersOnly: true });
      await progressed();
      return entries.filter(isLive).map((entry) => messageOfEntry(entry, sayFault)).filter((message) => message !== undefined);
    },
    append: async (decided, progressed) => {
      let written = 0;
      for (const { fact, message: { address } } of decided) {
        if (await appendOutcome(client, { fact, address })) written += 1;
        await client.removeKey(BUCKETS.unread, SUBJECTS.address(address));
        await progressed();
      }
      return written;
    },
  };
}
