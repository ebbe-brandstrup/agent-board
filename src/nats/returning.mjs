import { BoardRefusal } from '../refusal.mjs';
import { BUCKETS } from './layout.mjs';
import { isLive } from './stream-views.mjs';
import { SUBJECTS } from './subjects.mjs';
import { appendOutcome } from './undeliverable.mjs';
import { addressOrUndefined } from './unread-walk.mjs';

const UNREAD_PREFIX = `$KV.${BUCKETS.unread}.`;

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
      return entries.filter(isLive).map((entry) => messageOf(entry, sayFault)).filter((message) => message !== undefined);
    },
    append: async (decided, progressed) => {
      let written = 0;
      for (const { fact, message: { address } } of decided) {
        if (await appendOutcome(client, { fact, address })) written += 1;
        await client.removeKey(BUCKETS.unread, keyOf(address));
        await progressed();
      }
      return written;
    },
  };
}

/** The message an unread entry is of, or undefined where its key names none, which is said. */
function messageOf({ subject }, sayFault) {
  const address = addressOrUndefined(subject.slice(UNREAD_PREFIX.length));
  if (address !== undefined) return { id: address.id, to: address.to, address };
  sayFault(subject, new BoardRefusal('bad-record', 'its key names no message'));
  return undefined;
}

/** The key of a message's entry in the `unread` bucket: its address, as its post's subject has it. */
const keyOf = (address) => SUBJECTS.post(address).slice('board.post.'.length);
