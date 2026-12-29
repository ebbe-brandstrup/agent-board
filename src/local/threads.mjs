import { mayRead, mayReadInbox } from '../grants.mjs';
import { BoardId } from '../ids.mjs';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { listingGiven, threadShown, threadsShown, threadStandIn } from '../thread-answers.mjs';
import { filteredPageWalk, listingAsked, pageOf, parseLabel, readerGrantsDigest, threadLabel, threadRevision } from '../thread-listing.mjs';
import { threadFor } from '../threads.mjs';
import { isStandIn } from '../unreadable.mjs';
import { answeredWalk } from '../walk.mjs';
import { isShownTo } from './forwarder.mjs';
import { readGrants } from './grants-folder.mjs';
import { membersShownTo } from './members-shown.mjs';
import { readViews, unlessTheViewsCannotBeRead } from './view-reads.mjs';
import { ViewNotRead } from './views.mjs';

const WALK_BATCH = 50;
const THREAD_LEVEL_FACTS = new Set(['placed', 'finished', 'reopened']);
const NUMBERED = /^[1-9]\d*$/;

/**
 * The local board's reads of threads, from its published views, each through one mark. Each takes the
 * board folder as `boardFolder` gives it.
 */

/**
 * One page of a member's threads, or `{ unchanged: true, revision }` when `asked.ifChanged` matches
 * the current revision. Readers with no cross-agent `read`/`inbox` grants read only their own
 * precomputed entries; readers with cross-agent grants compute every candidate thread uniformly
 * through `threadFor`.
 *
 * @param {import('../thread-listing.mjs').ListingAsked} asked
 * @param {{ afterListing?: () => Promise<void>, grants?: import('../grants.mjs').Grants }} [options]
 */
export async function threadsGiven(folder, reader, asked, options = {}) {
  const { grants, ...viewOptions } = options;
  return readViews(folder, async (views) => {
    const revision = grants === undefined ? undefined : threadRevision({
      board: views.mark.board ?? '',
      commit: views.mark.commit,
      token: views.mark.token ?? '',
      grants: readerGrantsDigest(grants, reader),
    });
    if (asked.ifChanged !== undefined && revision !== undefined && asked.ifChanged === revision) {
      return { unchanged: true, revision };
    }
    const crossAgent = grants === undefined ? [] : observedMembersOf(grants, reader);
    if (crossAgent.length === 0) return ownThreadsGiven(views, reader, asked, revision);
    return crossAgentThreadsGiven(views, grants, reader, crossAgent, asked, revision);
  }, viewOptions);
}

async function ownThreadsGiven(views, reader, asked, revision) {
  const entries = await views.threadEntries(reader);
  const labels = entries.map(({ label }) => label);
  const nameOf = new Map(entries.map(({ name, label }) => [label.id, name]));
  if (asked.of !== undefined && !asked.of.equals(reader)) {
    const { given, next, matchedLabels } = await answeredWalk(filteredPageWalk(labels, asked, WALK_BATCH), {
      entries: ({ ids }) => Promise.all(ids.map((id) => unlessTheViewsCannotBeRead(() => views.thread(reader, nameOf.get(id)), threadStandIn(id)))),
    }, 'local threads');
    return listingGiven({ threads: given, next, labels: matchedLabels, asked, revision });
  }
  const { given, next } = pageOf(labels, asked);
  const page = await Promise.all(given.map(({ id }) => unlessTheViewsCannotBeRead(() => views.thread(reader, nameOf.get(id)), threadStandIn(id))));
  return listingGiven({ threads: page, next, labels, asked, revision });
}

async function crossAgentThreadsGiven(views, grants, reader, crossAgent, asked, revision) {
  const candidatePlaces = new Map();
  for (const member of [reader, ...crossAgent]) {
    for (const { label } of await views.threadEntries(member)) {
      if (label.state === 'emptied') continue;
      candidatePlaces.set(label.id, Math.max(candidatePlaces.get(label.id) ?? 0, label.place));
    }
  }
  if (asked.of !== undefined) {
    const ofIds = new Set((await views.threadEntries(asked.of)).filter(({ label }) => label.state !== 'emptied').map(({ label }) => label.id));
    for (const id of [...candidatePlaces.keys()]) if (!ofIds.has(id)) candidatePlaces.delete(id);
  }
  const computed = (await Promise.all([...candidatePlaces].map(([id, maxPlace]) => computeThread(views, grants, reader, BoardId.parse(id), maxPlace))))
    .filter((item) => item !== undefined)
    .filter(({ thread }) => asked.of === undefined || (!isStandIn(thread) && thread.participants.some((member) => member.equals(asked.of))));
  const labels = computed.map(({ label }) => label);
  const byId = new Map(computed.map(({ label, thread }) => [label.id, thread]));
  const { given, next } = pageOf(labels, asked);
  return listingGiven({ threads: given.map(({ id }) => byId.get(id)), next, labels, asked, revision });
}

async function computeThread(views, grants, reader, threadId, maxPlace) {
  let visibleConfirmed = false;
  try {
    const ids = await views.postsEverIn(threadId);
    const loaded = await Promise.all(ids.map(async (id) => ({ id, msg: await views.message(id) })));
    const visible = loaded.filter(({ msg }) => isShownTo(grants, reader, msg.address));
    if (visible.length === 0) return undefined;
    visibleConfirmed = true;
    const placed = [];
    for (const { msg } of visible) {
      readPlacedRecord(() => ({ place: msg.place(), record: msg.post() }), placed);
      for (const fact of msg.rawFacts()) readPlacedRecord(() => ({ place: fact.place(), record: fact.record() }), placed);
    }
    const headWasVisible = visible.some(({ id }) => id.equals(threadId));
    if (!headWasVisible) {
      const headEntry = loaded.find(({ id }) => id.equals(threadId))?.msg ?? await views.message(threadId);
      for (const fact of headEntry.rawFacts()) {
        if (!NUMBERED.test(fact.kind)) continue;
        readPlacedRecord(() => {
          const record = fact.record();
          return THREAD_LEVEL_FACTS.has(record.fact) ? { place: fact.place(), record } : undefined;
        }, placed);
      }
    }
    placed.sort((one, other) => one.place - other.place);
    const thread = threadFor(reader, { id: threadId, records: placed.map(({ record }) => record), maySee: (post) => isShownTo(grants, reader, post) });
    if (thread === undefined) return undefined;
    const lastPlace = placed.find(({ record }) => record.kind === 'post' && record.id.equals(thread.last)).place;
    return { thread, label: parseLabel(threadLabel({ id: threadId, thread, place: lastPlace })) };
  } catch (error) {
    if (!(error instanceof ViewNotRead)) throw error;
    if (!visibleConfirmed) return undefined;
    return { thread: threadStandIn(threadId), label: fallbackLabel(threadId, maxPlace) };
  }
}

function readPlacedRecord(read, out) {
  try {
    const item = read();
    if (item !== undefined) out.push(item);
  } catch (error) {
    if (error instanceof ViewNotRead || !(error instanceof BoardRefusal)) throw error;
  }
}

function fallbackLabel(id, place) {
  return Object.freeze({ id: id.toString(), state: 'open', unread: false, kind: 'conversation', project: '=', effort: '=', place });
}

function observedMembersOf(grants, reader) {
  return [...grants.members.keys()].map((id) => MemberId.parse(id))
    .filter((member) => !member.equals(reader) && (mayRead(grants, reader, member) || mayReadInbox(grants, reader, member)));
}

/** @returns {Promise<object[]>} the posts of a thread the reader may see, as `threadShown` gives and refuses them */
export async function threadGiven(folder, reader, thread) {
  const grants = await readGrants(folder.grants);
  const maySee = (address) => address !== undefined && (address.from?.equals(reader) === true || address.to?.equals(reader) === true || isShownTo(grants, reader, address));
  return readViews(folder, async (views) => {
    const messages = [];
    for (const id of await views.postsEverIn(thread)) messages.push({ id, ...await views.message(id) });
    return threadShown(reader, thread, messages, maySee);
  });
}

/** The port's `threads`: refused `not-granted` for a reader the grants do not define. */
export async function threads(folder, reader, given, memberState) {
  const asked = listingAsked(given);
  const grants = await readGrants(folder.grants);
  const members = await membersShownTo(folder, reader, memberState);
  const page = await threadsGiven(folder, reader, asked, { grants });
  if (page.unchanged === true) return page;
  return { ...page, threads: await threadsShown(reader, page.threads, members) };
}
