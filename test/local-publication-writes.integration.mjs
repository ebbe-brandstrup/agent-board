import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { syncFolder } from '../src/local/files.mjs';
import { checkNext, publish, recordMadeWhereThereIsNone } from '../src/local/publication.mjs';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { readLastPage, readMark, readViews } from '../src/local/view-reads.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { ALL_OF_IT, criticsFirstPage, CRITICS_POSTS, FIRST, SECOND, boardWithOnePost, builder, critic, garbled, isThere, namesIn, publicationStamp, postOf, readByAMember, versionFileOf } from './support/places/local/published-board.mjs';
import { allInTurn } from './support/places/run-board.mjs';

/*
 * The local publication, against a real record and real folders: what a publication writes and in what order, what
 * it reports between writes, what a stop part way leaves members, and that it writes nothing while another
 * connection holds the record or while the record is being made.
 */

/** Which views of commit 1 are written at a moment. */
async function writtenNow(folder) {
  return {
    'commit file': await isThere(folder.views.commit(1)),
    link: (await namesIn(folder.views.links)).length > 0,
    page: (await namesIn(folder.views.source(CRITICS_POSTS))).length > 0,
    head: (await namesIn(folder.views.heads(critic))).length > 0,
    mark: (await readMark(folder)).commit === 1,
  };
}

/** How many views of the builder's and the critic's are written: links, commit files, pages, heads, refusals and the mark. */
async function viewsWritten(folder) {
  let written = (await namesIn(folder.views.links)).length + (await namesIn(path.join(folder.views.root, 'commits'))).length + ((await readMark(folder)).commit > 0 ? 1 : 0);
  for (const member of [builder, critic]) {
    written += (await namesIn(folder.views.heads(member))).length + (await namesIn(path.dirname(folder.views.refusal(member, 'any')))).length;
    for (const records of ['posts', 'facts']) {
      for (const of of ['sender', 'recipient']) written += (await readLastPage(folder, { records, of, member })) === undefined ? 0 : 1;
    }
  }
  return written;
}

/** How many times one publication of commit 1 reports its progress. */
async function reportsOfOnePublication() {
  const { folder, record } = await boardWithOnePost();
  let reports = 0;
  await publish(folder, record, { now: publicationStamp, progressed: async () => { reports += 1; } });
  record.close();
  return reports;
}

/**
 * The reports a publication of commit 1 makes before its mark: after the mark saying the commit is
 * being published, its read of the commit, its commit file, each of two links, the links' folder sync,
 * each of four pages' read and write, the critic's head, the post's place in its thread, and each of
 * its two members' entry of the thread.
 */
const REPORTS_BEFORE_THE_MARK = 1 + 1 + 1 + 2 + 1 + 4 * 2 + 1 + 1 + 2;

/**
 * Every folder under the views but the staging folder and the mark's own place: each holds an entry
 * the publication made. A folder is known by its inode, as a record's version folder is renamed once
 * its version lands in it.
 */
async function foldersHoldingViews(folder) {
  const found = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const inside = path.join(dir, entry.name);
      if (!entry.isDirectory() || inside === folder.views.staging || inside === folder.views.mark) continue;
      found.push({ inside, inode: (await stat(inside)).ino });
      await walk(inside);
    }
  };
  found.push({ inside: folder.views.root, inode: (await stat(folder.views.root)).ino });
  await walk(folder.views.root);
  return found;
}

/** The names each folder holding views holds now, by the folder's inode. */
async function entriesByFolder(folder) {
  const held = new Map();
  for (const { inside, inode } of await foldersHoldingViews(folder).catch(() => [])) held.set(inode, { inside, names: await namesIn(inside) });
  return held;
}

/** The folders, by inode, that gained an entry between two snapshots of `entriesByFolder`. */
function foldersThatGained(before, after) {
  return [...after].filter(([inode, { names }]) => names.some((name) => !(before.get(inode)?.names ?? []).includes(name))).map(([inode, { inside }]) => ({ inode, inside }));
}

const NOTHING = { post: undefined, delivered: undefined, unread: [], received: [], threads: [] };

test('a publication reports its progress after each write, and writes its commit file, then its links, pages and heads, and its mark last', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    const firstSeen = [];
    const progressed = async () => {
      for (const [view, written] of Object.entries(await writtenNow(folder))) if (written && !firstSeen.includes(view)) firstSeen.push(view);
    };
    await publish(folder, record, { now: publicationStamp, progressed });
    assert.deepEqual(firstSeen, ['commit file', 'link', 'page', 'head', 'mark']);
  } finally {
    record.close();
  }
});

test('a publication reports its progress after every view it writes, its pages and heads among them, so a forwarder can renew its lease between any two', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await record.decide(() => postOf(SECOND, 'back', { from: critic, to: builder }));
    const seen = [0];
    await publish(folder, record, { now: publicationStamp, progressed: async () => { seen.push(await viewsWritten(folder)); } });
    const mostBetweenTwoReports = Math.max(...seen.slice(1).map((count, index) => count - seen[index]));
    const [links, commitFiles, pages, heads, mark] = [4, 2, 8, 2, 1];
    assert.deepEqual([seen.at(-1), mostBetweenTwoReports], [links + commitFiles + pages + heads + mark, 1]);
  } finally {
    record.close();
  }
});

test('a publication stopped after any of its writes before the mark shows members nothing of the commit, and the next publication, from the mark, shows all of it, the post once', async () => {
  const reports = await reportsOfOnePublication();
  let stops = 0;
  for (let stopAt = 1; stopAt < reports; stopAt += 1) {
    const { folder, record } = await boardWithOnePost();
    try {
      let reported = 0;
      const stopping = async () => {
        reported += 1;
        if (reported === stopAt && (await readMark(folder)).commit === 0) throw new Error('stopped here');
      };
      const stopped = await publish(folder, record, { now: publicationStamp, progressed: stopping }).then(() => false, (error) => /stopped here/.test(error.message));
      if (!stopped) continue;
      stops += 1;
      assert.deepEqual(await readByAMember(folder), NOTHING, `stopped at report ${stopAt}`);
      assert.equal((await publish(folder, record, { now: publicationStamp })).commit, 1);
      assert.deepEqual(await readByAMember(folder), ALL_OF_IT, `stopped at report ${stopAt}`);
    } finally {
      record.close();
    }
  }
  assert.equal(stops, REPORTS_BEFORE_THE_MARK, 'a stop at each report before the mark');
});

test("a publication syncs every folder an entry of a commit's views landed in before it writes that commit's mark, and the mark's own folder after", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await record.decide(() => ({ outcome: 'refused', owner: builder, name: 'a.json', refusal: new BoardRefusal('not-granted', 'no') }));
    const syncs = [];
    const spied = async (synced) => {
      syncs.push({ synced, inode: (await stat(synced)).ino, markAt: (await readMark(folder)).commit });
      await syncFolder(synced);
    };
    const atEachMark = [await entriesByFolder(folder)];
    const snapshotAtANewMark = async () => {
      const mark = (await readMark(folder)).commit;
      if (atEachMark[mark] === undefined) atEachMark[mark] = await entriesByFolder(folder);
    };
    await publish(folder, record, { now: publicationStamp, syncFolder: spied, progressed: snapshotAtANewMark });
    const unsynced = [1, 2].flatMap((commit) => {
      const syncedBeforeItsMark = new Set(syncs.filter(({ markAt }) => markAt === commit - 1).map(({ inode }) => inode));
      return foldersThatGained(atEachMark[commit - 1], atEachMark[commit]).filter(({ inode }) => !syncedBeforeItsMark.has(inode)).map(({ inside }) => `commit ${commit}: ${inside}`);
    });
    assert.deepEqual([atEachMark.length, unsynced], [3, []]);
    assert.ok(syncs.some(({ synced }) => synced.startsWith(folder.views.mark)), "the mark's folder is synced");
  } finally {
    record.close();
  }
});

test('neither a publication nor a check writes a view while another connection holds the record', async () => {
  const { folder, record } = await boardWithOnePost();
  const another = openRecordForWriting(folder.record, { clock: virtualClock() });
  try {
    await another.whileHeld(() => assert.rejects(publish(folder, record, { now: publicationStamp }), RecordUnavailable));
    assert.deepEqual(await readByAMember(folder), NOTHING);
    await publish(folder, record, { now: publicationStamp });
    await rm(criticsFirstPage(folder), { recursive: true });
    await another.whileHeld(() => assert.rejects(checkNext(folder, record, undefined, { now: publicationStamp }), RecordUnavailable));
    assert.equal(await isThere(criticsFirstPage(folder)), false);
    await checkNext(folder, record, undefined, { now: publicationStamp });
    assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
  } finally {
    await allInTurn([another.close, record.close]);
  }
});

test('a board whose record is being made reads as one holding nothing, the views of the record before gone, until the record is there', async () => {
  const { folder, record } = await boardWithOnePost();
  await publish(folder, record, { now: publicationStamp });
  record.close();
  await rm(folder.record);
  const read = [];
  const progressed = async () => read.push(await readByAMember(folder));
  await recordMadeWhereThereIsNone(folder, { clock: virtualClock(), progressed });
  assert.ok(read.length > 0);
  assert.deepEqual([...read, await readByAMember(folder)], Array(read.length + 1).fill(NOTHING));
});

/** What members read once a new record holds a post from the critic: the critic's unread, the old record's first post, and the builder's unread. */
const readAfterTheRecordWasMade = (folder) => readViews(folder, async (views) => ({
  criticsUnread: (await views.head(critic)).unread,
  first: await views.message(FIRST).then((held) => held.post()?.text, () => undefined),
  buildersUnread: (await views.head(builder)).unread,
}));

for (const { mark, left } of [
  { mark: 'kept', left: async () => {} },
  { mark: 'lost', left: (folder) => rm(folder.views.mark, { recursive: true }) },
  { mark: 'damaged', left: async (folder) => garbled(await versionFileOf(folder.views.mark)) },
]) {
  test(`views left with no record beside them, their mark ${mark}, are set aside as the record is made, so members read none of them`, async () => {
    const { folder, record } = await boardWithOnePost();
    await publish(folder, record, { now: publicationStamp });
    record.close();
    await rm(folder.record);
    await left(folder);
    await recordMadeWhereThereIsNone(folder, { clock: virtualClock() });
    const made = openRecordForWriting(folder.record, { clock: virtualClock() });
    try {
      await made.decide(() => postOf(SECOND, 'after the record was made', { from: critic, to: builder }));
      await publish(folder, made, { now: publicationStamp });
    } finally {
      made.close();
    }
    assert.deepEqual(await readAfterTheRecordWasMade(folder), { criticsUnread: [], first: undefined, buildersUnread: [SECOND.toString()] });
  });
}
