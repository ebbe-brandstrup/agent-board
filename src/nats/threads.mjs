import { BoardRefusal } from '../refusal.mjs';
import { listingGiven, threadShown, threadsShown, threadStandIn } from '../thread-answers.mjs';
import { filteredPageWalk, listingAsked, pageOf, parseThread, threadRevision } from '../thread-listing.mjs';
import { isStandIn } from '../unreadable.mjs';
import { answeredWalk } from '../walk.mjs';
import { STREAM, THREADS } from './layout.mjs';
import { publishedListWithSeq } from './member-lists.mjs';
import { messageAt } from './messages.mjs';
import { mayShowUnder, threadIndexFilters } from './permissions.mjs';
import { textOf } from './stored-messages.mjs';
import { SUBJECTS, VIEWS } from './subjects.mjs';
import { labelsHeld } from './thread-entries.mjs';

/** How many of a thread's posts or entries are read at once. */
const READ_AT_ONCE = 50;
/** How many thread-index listings run concurrently on fallback, staying below `VIEWS`. */
const FALLBACK_CONCURRENCY = Math.max(1, VIEWS - 1);

/** A NATS member's reads of threads: a listing from the entries published for it (`thread-entries.mjs`), and one thread from the board's record. */

/**
 * One page of the member's threads, or `{ unchanged: true, revision }` when `ifChanged` matches.
 *
 * @param {object} client the member's client
 * @param {object} given as `listingAsked` takes it
 * @param {import('../member-list.mjs').MemberLookUps} lookUps the port's
 * @param {string} [server] the NATS server URL, distinguishing boards in `revision`
 */
export async function threads(client, given, lookUps, server = '') {
  const asked = listingAsked(given);
  const { listed, seq: addressableSeq, at: addressableAt } = await publishedListWithSeq(client);
  const followed = await client.get(THREADS, SUBJECTS.threadsFollowed);
  const revision = threadRevision({
    server,
    followed: followed === null ? '' : (textOf(followed) ?? ''),
    followedSeq: followed?.seq ?? 0,
    followedAt: followed?.time?.toISOString() ?? '',
    addressableSeq,
    addressableAt,
  });
  if (asked.ifChanged !== undefined && asked.ifChanged === revision) return { unchanged: true, revision };
  const labels = await labelsListed(client, asked);
  if (asked.of !== undefined) {
    const { given: page, next, matchedLabels } = await answeredWalk(filteredPageWalk(labels, asked, READ_AT_ONCE), {
      entries: ({ ids }) => Promise.all(ids.map((id) => entryOf(client, id))),
    }, 'nats threads');
    return listingGiven({ threads: await threadsShown(client.member, page, { listed, lookUps }), next, labels: matchedLabels, asked, revision });
  }
  const { given: page, next } = pageOf(labels, asked);
  const entries = (await Promise.all(page.map(({ id }) => entryOf(client, id)))).filter((entry) => entry !== undefined);
  return listingGiven({ threads: await threadsShown(client.member, entries, { listed, lookUps }), next, labels, asked, revision });
}

/** The label of each thread whose entry a listing may give. */
async function labelsListed(client, { state, kinds, project, effort }) {
  const listings = await Promise.all(kinds.map((kind) => client.list(THREADS, SUBJECTS.threadEntriesListed(client.member, { state, kind, project, effort }), { headersOnly: true })));
  return labelsHeld(listings.flat());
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

/** @returns {Promise<object[]>} the posts of a thread the reader may see, as `threadShown` gives and refuses them */
export async function thread(client, id) {
  const entry = await entryOf(client, id);
  const participants = entry !== undefined && !isStandIn(entry) ? [...entry.participants, client.member] : undefined;
  const filters = threadIndexFilters(client.permissions, id, participants);
  const indexed = [];
  for (let at = 0; at < filters.length; at += FALLBACK_CONCURRENCY) {
    indexed.push(...(await Promise.all(filters.slice(at, at + FALLBACK_CONCURRENCY).map((filter) => client.list(STREAM, filter)))).flat());
  }
  const posts = [...new Map(indexed.map((each) => [each.subject, each])).values()];
  const messages = [];
  for (let at = 0; at < posts.length; at += READ_AT_ONCE) {
    messages.push(...await Promise.all(posts.slice(at, at + READ_AT_ONCE).map((each) => messageAt(client, SUBJECTS.parseAddress(each.string())))));
  }
  return threadShown(client.member, id, messages.filter((message) => message !== undefined).sort((one, other) => one.place - other.place), (address) => mayShowUnder(client.permissions, address));
}
