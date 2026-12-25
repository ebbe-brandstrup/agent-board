import { readOr } from '../forwarder/faults-said.mjs';
import { parseFactOf, parsePostOf } from '../records.mjs';
import { entriesOf, parseLabel } from '../thread-listing.mjs';
import { isOfTheBoard } from './failures.mjs';
import { STREAM, THREADS } from './layout.mjs';
import { isMoreThanOneAnswer } from './settled-requests.mjs';
import { textOf } from './stored-messages.mjs';
import { SUBJECTS } from './subjects.mjs';

/** How many facts are followed before what they changed is published and the place reached is kept. */
const FOLLOWED_AT_ONCE = 256;
/** How many posts' records one request asks for, and how many posts of a thread's index one gives. */
const POSTS_AT_ONCE = 50;
const INDEXED_AT_ONCE = 1000;
/** How often one thread is read again where it changed, or a server was behind, while it was read; and how long to wait before each. */
const TRIES = 8;
const BETWEEN_TRIES_MS = 50;

/**
 * The entries of threads a NATS board's forwarder publishes for its members (`thread-listing.mjs`),
 * computed from the board's record alone. Every post is recorded with a fact, and nothing else changes
 * a thread, so what follows the facts from the place kept at `SUBJECTS.threadsFollowed` learns of every
 * change; that place moves only once what it covers is published, so a forwarder killed between a
 * record and its entries leaves them to the next.
 */

/**
 * @param {string | undefined} text what the board keeps of how far its threads are published
 * @returns {number} the place in the record's order, 0 where it says none, so every thread is published again
 */
export function publishedThrough(text) {
  return /^[1-9]\d*$/.test(text ?? '') ? Number(text) : 0;
}

/**
 * @param {{ subject: string, seq: number }[]} entries entries of one member's
 * @returns {import('../thread-listing.mjs').ThreadLabel[]} the label of each thread they are of, once: that of
 *   its last entry, since an older one stands beside it until the forwarder has removed it
 */
export function labelsHeld(entries) {
  const labels = entries.toSorted((one, other) => one.seq - other.seq).map(({ subject }) => parseLabel(SUBJECTS.labelIn(subject))).filter((label) => label !== undefined);
  return [...new Map(labels.map((label) => [label.id, label])).values()];
}

/**
 * What brings the entries held of a thread to those computed of it.
 *
 * @param {import('../ids.mjs').BoardId} thread
 * @param {{ member: import('../member-id.mjs').MemberId, label: string, text: string }[]} entries as `entriesOf` gives them
 * @param {{ subject: string, seq: number, text: string | undefined }[]} held every entry held of the
 *   thread, its text undefined where it cannot be read
 * @returns {{ writes: { subject: string, of: string, after: number, text: string }[], superseded: number[] }}
 *   each write on `after`, the place of the last entry held on the filter `of`, the member's entries of
 *   the thread, 0 where there is none; and the places of the entries to remove once those are written
 */
export function entriesToWrite(thread, entries, held) {
  const writes = [];
  const superseded = [];
  for (const { member, label, text } of entries) {
    const subject = SUBJECTS.threadEntry(member, label);
    const ofTheMember = held.filter((one) => SUBJECTS.memberIn(one.subject) === member.toString()).sort((one, other) => one.seq - other.seq);
    const last = ofTheMember.at(-1);
    if (last?.subject !== subject || last.text !== text) writes.push({ subject, of: SUBJECTS.threadEntryOf(member, thread), after: last?.seq ?? 0, text });
    superseded.push(...ofTheMember.filter((one) => one.subject !== subject).map(({ seq }) => seq));
  }
  return { writes, superseded };
}

/**
 * Publishes every entry of a thread that the facts recorded since the place kept change, and keeps the
 * place reached, a stretch of facts at a time.
 *
 * @param {object} client a forwarder's client
 * @param {{ sayFault: import('../forwarder/faults-said.mjs').SayFault, progressed: () => Promise<void> }} run
 *   `sayFault` is told each record that cannot be read, which is left out; `progressed` is called after each thread
 *   and at which a fault met in one thread, that is not the board's, is said and the rest go on. A thread that goes on
 *   changing as it is read ends this with the place as it was, so the next pass goes on from there
 */
export async function threadsPublished(client, { sayFault, progressed }) {
  const kept = await client.get(THREADS, SUBJECTS.threadsFollowed);
  let place = { through: publishedThrough(kept === null ? undefined : textOf(kept)), revision: kept?.seq ?? 0 };
  for (;;) {
    const facts = await client.page(STREAM, 'board.fact.>', { from: place.through + 1, most: FOLLOWED_AT_ONCE });
    if (facts.length === 0) return;
    for (const { thread, recordedAt } of (await threadsChanged(client, facts, sayFault)).values()) {
      if (!(await publishedPastFaults(client, thread, recordedAt, sayFault))) return;
      await progressed();
    }
    const through = facts.at(-1).seq;
    const revision = await client.writeAfter(SUBJECTS.threadsFollowed, String(through), { of: SUBJECTS.threadsFollowed, after: place.revision });
    if (revision === undefined) return;
    place = { through, revision };
  }
}

/** Every thread a post that `facts` are about was ever in, each with the place of the last of those facts. */
async function threadsChanged(client, facts, sayFault) {
  const posts = new Map();
  for (const { subject, seq } of facts) {
    const { value } = readOr(subject, () => SUBJECTS.parseFact(subject), sayFault);
    if (value !== undefined) posts.set(value.id.toString(), { id: value.id, recordedAt: seq });
  }
  const changed = new Map();
  for (const { id, recordedAt } of posts.values()) {
    for (const thread of await threadsEverOf(client, id, sayFault)) changed.set(thread.toString(), { thread, recordedAt: Math.max(recordedAt, changed.get(thread.toString())?.recordedAt ?? 0) });
  }
  return changed;
}

async function threadsEverOf(client, id, sayFault) {
  const threads = [];
  for (let from = 1; ;) {
    const indexed = await client.first(STREAM, SUBJECTS.threadsOfPost(id), from);
    if (indexed === null) return threads;
    from = indexed.seq + 1;
    const { value } = readOr(indexed.subject, () => SUBJECTS.threadIn(indexed.subject), sayFault);
    if (value !== undefined) threads.push(value);
  }
}

/** `threadPublished`, a fault met in the thread itself being said and the thread left as it was published, so it holds up no other. */
async function publishedPastFaults(client, thread, recordedAt, sayFault) {
  try {
    return await threadPublished(client, thread, recordedAt, sayFault);
  } catch (error) {
    if (isOfTheBoard(error)) throw error;
    sayFault(`the thread ${thread}`, error);
    return true;
  }
}

/**
 * Publishes the entries of one thread as the record holds it. What is held is read before the record,
 * and each write is on what was read, so a forwarder that was paused, or runs beside another, never
 * puts an older entry in the place of a newer one: its write is refused, and it reads again. It reads
 * again too where a server answered without the record at `recordedAt`, the one the thread is published for,
 * unless something of the thread could not be read, which may be that record.
 *
 * @returns {Promise<boolean>} whether they are published; false where every try found the thread changing
 */
async function threadPublished(client, thread, recordedAt, sayFault) {
  for (let tries = 0; tries < TRIES; tries += 1) {
    if (tries > 0) await client.clock.sleep(BETWEEN_TRIES_MS);
    const held = (await client.lastMessages(THREADS, SUBJECTS.entriesOfThread(thread))).map((entry) => ({ subject: entry.subject, seq: entry.seq, text: textOf(entry) }));
    const { records, isWhole } = await recordsOfThread(client, thread, sayFault);
    if (isWhole && records.every(({ place }) => place < recordedAt)) continue;
    if (await isWritten(client, entriesToWrite(thread, entriesOf(thread, records), held))) return true;
  }
  return false;
}

async function isWritten(client, { writes, superseded }) {
  for (const { subject, of, after, text } of writes) if (await client.writeAfter(subject, text, { of, after }) === undefined) return false;
  for (const seq of superseded) await client.jsm.streams.deleteMessage(THREADS, seq, false).catch(() => {});
  return true;
}

/** Every post that was ever in the thread and every fact about one, as `entriesOf` takes them, and whether the board says where each of them is. */
async function recordsOfThread(client, thread, sayFault) {
  const addresses = [];
  for (let from = 1; ;) {
    const indexed = await client.page(STREAM, SUBJECTS.postsEverIn(thread), { from, most: INDEXED_AT_ONCE });
    if (indexed.length === 0) break;
    from = indexed.at(-1).seq + 1;
    addresses.push(...indexed.map((entry) => readOr(entry.subject, () => SUBJECTS.parseAddress(entry.string()), sayFault).value));
  }
  const stored = [];
  const named = addresses.filter((address) => address !== undefined);
  for (let at = 0; at < named.length; at += POSTS_AT_ONCE) stored.push(...await recordsAt(client, named.slice(at, at + POSTS_AT_ONCE)));
  const records = stored.map((record) => heldRecord(record, sayFault)).filter((record) => record !== undefined);
  return { records, isWhole: records.length === stored.length && !addresses.includes(undefined) };
}

/** The records at `addresses`: asked for together, and where they are more than one answer holds, by halves, down to one post's facts a page at a time. */
async function recordsAt(client, addresses) {
  try {
    return await client.lastMessages(STREAM, addresses.flatMap((address) => [SUBJECTS.post(address), SUBJECTS.fact('*', address)]));
  } catch (error) {
    if (!isMoreThanOneAnswer(error)) throw error;
  }
  if (addresses.length === 1) return recordsOfOnePost(client, addresses[0]);
  const half = Math.ceil(addresses.length / 2);
  return [...await recordsAt(client, addresses.slice(0, half)), ...await recordsAt(client, addresses.slice(half))];
}

async function recordsOfOnePost(client, address) {
  const records = await client.lastMessages(STREAM, SUBJECTS.post(address));
  for (let from = 1; ;) {
    const facts = await client.page(STREAM, SUBJECTS.fact('*', address), { from, most: INDEXED_AT_ONCE });
    if (facts.length === 0) return records;
    records.push(...facts);
    from = facts.at(-1).seq + 1;
  }
}

/** A stored record as `entriesOf` takes one; undefined for one whose headers do not say where it is held. */
function heldRecord(stored, sayFault) {
  const { subject, seq: place } = stored;
  if (subject === undefined) return undefined;
  if (subject.startsWith('board.post.')) {
    const { value: address } = readOr(subject, () => SUBJECTS.parsePost(subject), sayFault);
    return address === undefined ? undefined : { place, address, record: readOr(subject, () => parsePostOf(stored.string(), address), sayFault).value };
  }
  return { place, record: readOr(subject, () => parseFactOf(stored.string(), SUBJECTS.parseFact(subject)), sayFault).value };
}
