import { OUTCOME_KINDS, RECIPIENTS_OUTCOME } from '../outcomes.mjs';
import { parseFactOf, serialiseRecord } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { EMPTY_WAKE_RECORD, parseWakeRecord } from '../wake-record.mjs';
import { BUCKETS } from './layout.mjs';
import { memberRecordAsTheForwarderReadsIt } from './member-records.mjs';
import { isHeldAt } from './messages.mjs';
import { storedAt } from './record.mjs';
import { textOf } from './stored-messages.mjs';
import { isLive } from './stream-views.mjs';
import { isWrongLastSequence } from './stream-writes.mjs';
import { SUBJECTS } from './subjects.mjs';
import { addressOrUndefined } from './unread-walk.mjs';

const UNREAD_PREFIX = `$KV.${BUCKETS.unread}.`;

/**
 * What the NATS board answers of the messages its forwarder follows until each has an outcome, and
 * where it appends their undeliverable facts: the store `undeliverableDecided` takes.
 *
 * The messages posted since a look are the entries added to the `unread` bucket since, read by the
 * bucket's own sequence, so a message read before the forwarder looks is never followed. A message is
 * read from its address and its delivered fact, never its post's text, so a post whose text cannot be
 * read gets its fact as any other; one whose delivered fact cannot be read gets none, and the pass
 * says why.
 *
 * @param {object} client a forwarder's client
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault
 * @returns {import('../forwarder/undeliverable-pass.mjs').UndeliverableStore}
 */
export function natsUndeliverableStore(client, sayFault) {
  return {
    postedSince: (next, progressed) => unreadSince(client, next ?? 1, { sayFault, progressed }),
    deliveryOf: ({ address }) => deliveryOf(client, address),
    outcomeFactsOf: ({ address }) => outcomeFactsAt(client, address),
    memberRecordOf: (member) => memberRecordAsTheForwarderReadsIt(client, member),
    wakeRecordOf: (member) => wakeRecordAsRead(client, member),
    append: (decided, progressed) => appendUndeliverable(client, decided.map(({ fact, message }) => ({ fact, address: message.address })), progressed),
  };
}

/** The messages whose `unread` entries were added from the bucket's sequence `next` on, and the sequence after the last. */
async function unreadSince(client, next, { sayFault, progressed }) {
  const messages = [];
  for (;;) {
    const entry = await client.first(`KV_${BUCKETS.unread}`, `${UNREAD_PREFIX}>`, next);
    if (entry === null) return { messages, cursor: next };
    await progressed();
    next = entry.seq + 1;
    if (!isLive(entry)) continue;
    const address = addressOrUndefined(entry.subject.slice(UNREAD_PREFIX.length));
    if (address === undefined) sayFault(entry.subject, new BoardRefusal('bad-record', 'its key names no message'));
    else messages.push({ id: address.id, to: address.to, address });
  }
}

/** When the message at `address` was delivered, as its delivered fact says, or why the board holds none it can read. */
async function deliveryOf(client, address) {
  const stored = await storedAt(client, SUBJECTS.fact('delivered', address), (text) => parseFactOf(text, { id: address.id, key: 'delivered' }), () => {});
  if (stored === undefined) return { unreadable: `the board holds the post ${address.id} and no delivered fact of it` };
  if ('value' in stored) return { at: stored.value.at };
  if (!(stored.error instanceof BoardRefusal)) throw stored.error;
  return { unreadable: stored.error.message };
}

/** The facts of `OUTCOME_KINDS` held of the message at `address`, by kind, each there whether or not it can be read. */
async function outcomeFactsAt(client, address) {
  const facts = {};
  for (const kind of OUTCOME_KINDS) if (await isHeldAt(client, SUBJECTS.fact(kind, address))) facts[kind] = true;
  return facts;
}

/**
 * Appends undeliverable facts the forwarder decided, each as `appendOutcome` does. A return recorded since
 * the decision leaves both held, and `outcomeOf` gives the return.
 *
 * @param {object} client a forwarder's client
 * @param {{ fact: import('../records.mjs').Fact, address: { to: object, id: object, from: object } }[]} decided
 *   each undeliverable fact with the address of its message
 * @param {() => Promise<void>} [progressed] called after each fact's write is answered
 * @returns {Promise<number>} how many it wrote
 * @throws what the server or the connection raised, and what `progressed` throws
 */
export async function appendUndeliverable(client, decided, progressed = async () => {}) {
  let written = 0;
  for (const { fact, address } of decided) {
    if (await appendOutcome(client, { fact, address })) written += 1;
    await progressed();
  }
  return written;
}

/**
 * Appends an outcome the forwarder decided, at the subject its identity gives it and
 * only where the board holds no read of its message by the moment the stream takes it: the write
 * expects no message on the subject of the outcome the recipient records (`RECIPIENTS_OUTCOME`), so a
 * read recorded since the decision was made leaves it unwritten, and the stream takes one message
 * per subject, so a fact another pass wrote leaves it unwritten too. So the stream's commit boundary, not
 * the moment the decision was made, settles whether a message read is given one. A write can expect one
 * subject empty, so another of the forwarder's outcomes held of the message does not stop it.
 *
 * @param {object} client a forwarder's client
 * @param {{ fact: import('../records.mjs').Fact, address: { to: object, id: object, from: object } }} decided
 *   a fact of a kind in `OUTCOME_KINDS`, with the address of its message
 * @returns {Promise<boolean>} whether it wrote it
 * @throws what the server or the connection raised
 */
export async function appendOutcome(client, { fact, address }) {
  const unlessRead = { expect: { lastSubjectSequence: 0, lastSubjectSequenceSubject: SUBJECTS.fact(RECIPIENTS_OUTCOME, address) } };
  try {
    return await client.writeOnce(SUBJECTS.fact(fact.fact, address), serialiseRecord(fact), unlessRead) !== undefined;
  } catch (error) {
    if (isWrongLastSequence(error)) return false;
    throw error;
  }
}

/**
 * The member's wake record as the forwarder reads it, from the bucket's stream leader, as every read
 * of a wake record is made.
 *
 * @param {object} client a forwarder's client
 * @param {import('../member-id.mjs').MemberId} member
 * @returns {Promise<{ record: import('../wake-record.mjs').WakeRecord } | { unreadable: string }>} the
 *   record, the empty one where none is held; or why what is held cannot be read
 * @throws what the server or the connection raised
 */
export async function wakeRecordAsRead(client, member) {
  const entry = await client.first(`KV_${BUCKETS.wakes}`, `$KV.${BUCKETS.wakes}.${SUBJECTS.memberKey(member)}`);
  if (entry === null || !isLive(entry)) return { record: EMPTY_WAKE_RECORD };
  const text = textOf(entry);
  if (text === undefined) return { unreadable: "the member's wake record is held under headers that cannot be read" };
  try {
    return { record: parseWakeRecord(text) };
  } catch (error) {
    if (error instanceof BoardRefusal) return { unreadable: error.message };
    throw error;
  }
}
