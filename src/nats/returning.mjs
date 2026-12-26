import { BUCKETS } from './layout.mjs';
import { sideBySide } from './pass-steps.mjs';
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
 * an entry the next one finds, never a message off the list with no outcome. Different messages' facts are
 * written side by side (`sideBySide`), as none waits on another's.
 *
 * @param {object} client a forwarder's client
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault told of each entry whose key names no
 *   message, which is passed over
 * @returns {import('../forwarder/returning.mjs').ReturnStore}
 */
export function natsReturnStore(client, sayFault) {
  return {
    unreadOf: async (members, progressed, most = Infinity) => {
      const filters = members.map((member) => `${UNREAD_PREFIX}${SUBJECTS.unreadOf(member)}`);
      const messages = [];
      for (let after = 0; ;) {
        const entries = await client.list(`KV_${BUCKETS.unread}`, filters, { after, most, headersOnly: true });
        await progressed();
        messages.push(...entries.filter(isLive).map((entry) => messageOfEntry(entry, sayFault)).filter((message) => message !== undefined));
        if (entries.length < most || messages.length >= most) return messages.slice(0, most);
        after = entries.at(-1).seq;
      }
    },
    append: async (decided, progressed) => (await sideBySide(decided, returned, progressed)).filter(Boolean).length,
  };

  /** Returns one message and takes it off its member's unread ones; resolves to whether it wrote the fact. */
  async function returned({ fact, message: { address } }) {
    const isWritten = await appendOutcome(client, { fact, address });
    await client.removeKey(BUCKETS.unread, SUBJECTS.address(address));
    return isWritten;
  }
}
