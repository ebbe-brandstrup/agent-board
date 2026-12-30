import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkNext, publish } from '../src/local/publication.mjs';
import { threadGiven, threadsGiven } from '../src/local/threads.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newRecurringFact } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { listingAsked } from '../src/thread-listing.mjs';
import { AT, boardWithOnePost, builder, critic, FIRST, namesIn, postOf, publicationStamp, SECOND, THIRD } from './support/places/local/published-board.mjs';

/*
 * The local publication, against a real record and real folders: its views of threads: older entries removed
 * under a listing, a change recorded and not yet published, and views lost or damaged and checked again.
 */

const published = (folder, record) => publish(folder, record, { now: publicationStamp });
const moved = (about, thread, number = 1) => ({ outcome: 'recorded', records: [newRecurringFact({ id: THIRD, number, fact: 'filed', about, by: builder, at: AT, thread })] });
/** The threads the critic is listed, each with its last post and its count of unread ones. */
const criticsThreads = async (folder, options) => (await threadsGiven(folder, critic, listingAsked({}), options)).threads.map(({ id, last, unread }) => [id, last, unread].map(String));
const criticsEntries = (folder) => namesIn(folder.views.threads(critic));

async function onABoardWithOnePost(work) {
  const { folder, record } = await boardWithOnePost();
  try {
    await published(folder, record);
    await work({ folder, record });
  } finally {
    record.close();
  }
}

test('a move is published to both threads it changed, the thread it left empty being listed no more, and a move recorded by a forwarder that ended before publishing it is published by the next', () => onABoardWithOnePost(async ({ folder, record }) => {
  await record.decide(() => postOf(SECOND, 'later'));
  await published(folder, record);
  assert.deepEqual(await criticsThreads(folder), [[SECOND, SECOND, 1], [FIRST, FIRST, 1]].map((each) => each.map(String)));
  await record.decide(() => moved(SECOND, FIRST));
  assert.equal((await criticsThreads(folder)).length, 2, 'the move is recorded and not published');
  await published(folder, record);
  assert.deepEqual(await criticsThreads(folder), [[FIRST, SECOND, 2].map(String)]);
  assert.deepEqual((await threadGiven(folder, critic, FIRST)).map(({ id }) => String(id)), [FIRST, SECOND].map(String));
  await assert.rejects(threadGiven(folder, critic, SECOND), (error) => error instanceof BoardRefusal && error.code === 'unknown-thread');
}));

test("a member's older entries of a thread are removed once a later one counts, and a listing whose entries were removed under it is made again through the newer mark", () => onABoardWithOnePost(async ({ folder, record }) => {
  await record.decide(() => (postOf(SECOND, 'in the same thread', { thread: FIRST })));
  let listings = 0;
  const listed = await criticsThreads(folder, { afterListing: async () => {
    listings += 1;
    if (listings === 1) await published(folder, record);
  } });
  assert.deepEqual([listings, listed], [2, [[FIRST, SECOND, 2].map(String)]]);
  assert.equal((await criticsEntries(folder)).length, 1);
}));

test("a check writes a thread's views again as the record gives them, where one was lost or holds something else", () => onABoardWithOnePost(async ({ folder, record }) => {
  const [entry] = await criticsEntries(folder);
  const views = [path.join(folder.views.threads(critic), entry), path.join(folder.views.thread(FIRST), (await namesIn(folder.views.thread(FIRST)))[0])];
  const whole = [await criticsThreads(folder), (await threadGiven(folder, critic, FIRST)).length];
  await writeFile(views[0], 'garbage');
  assert.match((await threadsGiven(folder, critic, listingAsked({}))).threads[0].unreadable, new RegExp(`board thread ${FIRST}`));
  await checkNext(folder, record, undefined, { now: publicationStamp });
  for (const view of views) await rm(view);
  await checkNext(folder, record, undefined, { now: publicationStamp });
  assert.deepEqual([await criticsThreads(folder), (await threadGiven(folder, critic, FIRST)).length], whole);
}));

test('A70, A71, A72: a reader with cross-agent grants lists other agents’ threads with firstLine, filters by --of, reads them, and sees unchanged on matching revision', () => onABoardWithOnePost(async ({ folder, record }) => {
  const owner = MemberId.parse('owner');
  const table = {
    members: {
      owner: { read: ['run/builder'], inbox: ['run/critic'] },
      'run/builder': { address: ['run/critic'] },
      'run/critic': { address: ['run/builder'] },
    },
  };
  const grants = grantsFrom(table);
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'team.json'), JSON.stringify(table));
  const first = await threadsGiven(folder, owner, listingAsked({}), { grants });
  assert.equal(first.threads.length, 1);
  assert.equal(String(first.threads[0].id), String(FIRST));
  assert.equal(first.threads[0].firstLine, 'published');
  assert.equal(first.threads[0].unread, 0);
  assert.equal(first.threads[0].finished, false);
  assert.ok(typeof first.revision === 'string' && first.revision.length > 0);

  const unchanged = await threadsGiven(folder, owner, listingAsked({ ifChanged: first.revision }), { grants });
  assert.deepEqual(unchanged, { unchanged: true, revision: first.revision });

  const filtered = await threadsGiven(folder, owner, listingAsked({ of: builder }), { grants });
  assert.deepEqual(filtered.threads.map(({ id }) => String(id)), [String(FIRST)]);
  const noneForOwner = await threadsGiven(folder, owner, listingAsked({ of: owner }), { grants });
  assert.deepEqual(noneForOwner.threads, []);

  const posts = await threadGiven(folder, owner, FIRST);
  assert.deepEqual(posts.map(({ id }) => String(id)), [String(FIRST)]);

  await record.decide(() => postOf(SECOND, 'second'));
  await published(folder, record);
  const after = await threadsGiven(folder, owner, listingAsked({ ifChanged: first.revision }), { grants });
  assert.notEqual(after.unchanged, true);
  assert.notEqual(after.revision, first.revision);
  assert.equal(after.threads.length, 2);
}));
