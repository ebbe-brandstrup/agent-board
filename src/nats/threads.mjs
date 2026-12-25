import { parseLabel, parseThread, listingAsked, pageOf, totalOf } from '../thread-listing.mjs';
import { threadShown, threadsShown, threadStandIn } from '../thread-answers.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { STREAM, THREADS } from './layout.mjs';
import { publishedListFor } from './member-lists.mjs';
import { messageAt } from './messages.mjs';
import { SUBJECTS } from './subjects.mjs';

/** How many of a thread's posts are read at once. */
const READ_AT_ONCE = 50;

/** A NATS member's reads of threads: a listing from the entries published for it (`thread-entries.mjs`), and one thread from the board's record. */

/**
 * One page of the member's threads. It reads the subjects of the entries the listing may give, and the
 * text of those it gives and no other.
 *
 * @param {object} client the member's client
 * @param {object} given as `listingAsked` takes it
 * @param {(member: import('../member-id.mjs').MemberId) => Promise<object>} memberState the port's
 * @returns {Promise<{ threads: object[], next?: string, total?: { threads: number, unread: number } }>}
 */
export async function threads(client, given, memberState) {
  const asked = listingAsked(given);
  const listed = await publishedListFor(client);
  const labels = await labelsListed(client, asked);
  const { given: page, next } = pageOf(labels, asked);
  const entries = (await Promise.all(page.map(({ id }) => entryOf(client, id)))).filter((entry) => entry !== undefined);
  return { threads: await threadsShown(client.member, entries, { listed, memberState }), ...(next === undefined ? {} : { next }), ...(asked.counted ? { total: totalOf(labels, asked) } : {}) };
}

/** The label of each thread whose entry a listing may give, the newest where the forwarder is putting one in another's place. */
async function labelsListed(client, { state, kinds, project, effort }) {
  const listings = await Promise.all(kinds.map((kind) => client.list(THREADS, SUBJECTS.threadEntriesListed(client.member, { state, kind, project, effort }), { headersOnly: true })));
  const entries = listings.flat().sort((one, other) => one.seq - other.seq).map(({ subject }) => parseLabel(SUBJECTS.labelIn(subject)));
  return [...new Map(entries.filter((label) => label !== undefined).map((label) => [label.id, label])).values()];
}

/** The thread as its newest entry has it, or its stand-in where that cannot be read; undefined for one emptied since it was listed. */
async function entryOf(client, id) {
  const entry = await client.get(THREADS, SUBJECTS.threadEntryOf(client.member, id));
  if (entry === null) return undefined;
  try {
    return parseThread(entry.string());
  } catch (error) {
    if (error instanceof BoardRefusal) return threadStandIn(id);
    throw error;
  }
}

/** @returns {Promise<object[]>} the posts of a thread from and to the member, as `threadShown` gives and refuses them */
export async function thread(client, id) {
  const indexed = (await Promise.all(SUBJECTS.ofMemberInThread(id, client.member).map((filter) => client.list(STREAM, filter)))).flat();
  const posts = [...new Map(indexed.map((entry) => [entry.subject, entry])).values()];
  const messages = [];
  for (let at = 0; at < posts.length; at += READ_AT_ONCE) messages.push(...await Promise.all(posts.slice(at, at + READ_AT_ONCE).map((entry) => messageAt(client, SUBJECTS.parseAddress(entry.string())))));
  return threadShown(client.member, id, messages.filter((message) => message !== undefined).sort((one, other) => one.place - other.place));
}
