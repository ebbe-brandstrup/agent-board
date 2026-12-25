import { successorOf } from '../grants.mjs';
import { memberListOf } from '../member-list.mjs';
import { listingAsked, pageOf, totalOf } from '../thread-listing.mjs';
import { threadShown, threadsShown, threadStandIn } from '../thread-answers.mjs';
import { readGrants } from './grants-folder.mjs';
import { readViews, unlessTheViewsCannotBeRead } from './view-reads.mjs';

/**
 * The local board's reads of threads, from its published views, each through one mark. Each takes the
 * board folder as `boardFolder` gives it.
 */

/**
 * One page of a member's threads. It reads the names of the member's entries once, and the entries of
 * the threads it gives and no other.
 *
 * @param {import('../thread-listing.mjs').ListingAsked} asked
 * @param {{ afterListing?: () => Promise<void> }} [options] as `readViews` takes it
 * @returns {Promise<{ threads: (import('../threads.mjs').Thread | { id: object, unreadable: string })[], next?: string, total?: { threads: number, unread: number } }>}
 */
export async function threadsGiven(folder, reader, asked, options) {
  return readViews(folder, async (views) => {
    const entries = await views.threadEntries(reader);
    const labels = entries.map(({ label }) => label);
    const { given, next } = pageOf(labels, asked);
    const nameOf = new Map(entries.map(({ name, label }) => [label.id, name]));
    const threads = await Promise.all(given.map(({ id }) => unlessTheViewsCannotBeRead(() => views.thread(reader, nameOf.get(id)), threadStandIn(id))));
    return { threads, ...(next === undefined ? {} : { next }), ...(asked.counted ? { total: totalOf(labels, asked) } : {}) };
  }, options);
}

/** @returns {Promise<object[]>} the posts of a thread from and to the reader, as `threadShown` gives and refuses them */
export async function threadGiven(folder, reader, thread) {
  return readViews(folder, async (views) => {
    const messages = [];
    for (const id of await views.postsEverIn(thread)) messages.push({ id, ...await views.message(id) });
    return threadShown(reader, thread, messages);
  });
}

/** The port's `threads`: refused `not-granted` for a reader the grants do not define. */
export async function threads(folder, reader, given, memberState) {
  const asked = listingAsked(given);
  const grants = await readGrants(folder.grants);
  const listed = memberListOf(grants, reader);
  const page = await threadsGiven(folder, reader, asked);
  return { ...page, threads: await threadsShown(reader, page.threads, { listed, lookUps: { memberState, successorOf: async (member) => successorOf(grants, member) } }) };
}
