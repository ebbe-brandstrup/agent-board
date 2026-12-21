import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { syncFolder } from '../src/local/files.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { checkNext, publish, recordMadeWhereThereIsNone } from '../src/local/publication.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { readLastPage, readMark, readViews } from '../src/local/view-reads.mjs';
import { PAGE_SIZE } from '../src/local/views.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-publication-');
const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const [FIRST, SECOND, THIRD] = ['01KCB6Y0P0000000000000000A', '01KCB6Y0P0000000000000000B', '01KCB6Y0P0000000000000000C'].map((id) => BoardId.parse(id));
const AT = '2026-12-13T10:00:00.000Z';
/** Stamps the publication's temporaries; no case here meets a stale one. */
const now = () => 1_796_724_000_000;
const CRITICS_POSTS = { records: 'posts', of: 'recipient', member: critic };

const { DatabaseSync } = await loadSqlite();
const postOf = (id, text, { from = builder, to = critic } = {}) => ({ outcome: 'recorded', records: [newPost({ id, from, to, text, verifiedBy: 'grants-alone', at: AT, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: from, at: AT })] });

/** A board whose record holds, at commit 1, one post from the builder to the critic, with its delivered fact, and no views. */
async function boardWithOnePost() {
  const root = path.join(await newScratch(), 'board');
  await mkdir(root);
  const folder = boardFolder(root);
  await recordMadeWhereThereIsNone(folder, { clock: virtualClock() });
  const record = openRecordForWriting(folder.record, { clock: virtualClock() });
  await record.decide(() => postOf(FIRST, 'published'));
  return { folder, record };
}

/** What a member reads of the board through the mark now: the first post, its delivered fact, the critic's unread and the posts to the critic. */
async function readByAMember(folder) {
  return readViews(folder, async (views) => {
    const message = await views.message(FIRST);
    return {
      post: message.post()?.text,
      delivered: message.facts().delivered,
      unread: (await views.head(critic)).unread,
      received: (await views.recordsAfter(CRITICS_POSTS, 0, 10)).map(({ record }) => record.text),
    };
  });
}
const NOTHING = { post: undefined, delivered: undefined, unread: [], received: [] };
const ALL_OF_IT = { post: 'published', delivered: AT, unread: [FIRST.toString()], received: ['published'] };

const isThere = (file) => stat(file).then(() => true, () => false);
const namesIn = (folder) => readdir(folder).catch(() => []);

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

test('a publication reports its progress after each write, and writes its commit file, then its links, pages and heads, and its mark last', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    const firstSeen = [];
    const progressed = async () => {
      for (const [view, written] of Object.entries(await writtenNow(folder))) if (written && !firstSeen.includes(view)) firstSeen.push(view);
    };
    await publish(folder, record, { now, progressed });
    assert.deepEqual(firstSeen, ['commit file', 'link', 'page', 'head', 'mark']);
  } finally {
    record.close();
  }
});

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

test('a publication reports its progress after every view it writes, its pages and heads among them, so a forwarder can renew its lease between any two', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await record.decide(() => postOf(SECOND, 'back', { from: critic, to: builder }));
    const seen = [0];
    await publish(folder, record, { now, progressed: async () => { seen.push(await viewsWritten(folder)); } });
    const mostBetweenTwoReports = Math.max(...seen.slice(1).map((count, index) => count - seen[index]));
    const [links, commitFiles, pages, heads, mark] = [4, 2, 8, 2, 1];
    assert.deepEqual([seen.at(-1), mostBetweenTwoReports], [links + commitFiles + pages + heads + mark, 1]);
  } finally {
    record.close();
  }
});

/** How many times one publication of commit 1 reports its progress. */
async function reportsOfOnePublication() {
  const { folder, record } = await boardWithOnePost();
  let reports = 0;
  await publish(folder, record, { now, progressed: async () => { reports += 1; } });
  record.close();
  return reports;
}

/**
 * The reports a publication of commit 1 makes before its mark: after the mark saying the commit is
 * being published, its read of the commit, its commit file, each of two links, the links' folder sync,
 * each of four pages' read and write, and the critic's head.
 */
const REPORTS_BEFORE_THE_MARK = 1 + 1 + 1 + 2 + 1 + 4 * 2 + 1;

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
      const stopped = await publish(folder, record, { now, progressed: stopping }).then(() => false, (error) => /stopped here/.test(error.message));
      if (!stopped) continue;
      stops += 1;
      assert.deepEqual(await readByAMember(folder), NOTHING, `stopped at report ${stopAt}`);
      assert.equal((await publish(folder, record, { now })).commit, 1);
      assert.deepEqual(await readByAMember(folder), ALL_OF_IT, `stopped at report ${stopAt}`);
    } finally {
      record.close();
    }
  }
  assert.equal(stops, REPORTS_BEFORE_THE_MARK, 'a stop at each report before the mark');
});

test("each commit is published on its own, its commit file holding that commit's records alone, so a publication made again after a stop writes the same file", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    const firstFile = await readFile(folder.views.commit(1), 'utf8');
    await record.decide(() => postOf(SECOND, 'later'));
    await assert.rejects(publish(folder, record, { now, progressed: async () => { throw new Error('stopped'); } }), /stopped/);
    assert.equal((await publish(folder, record, { now })).commit, 2);
    const ids = async (commit) => (await readFile(folder.views.commit(commit), 'utf8')).trim().split('\n').map((line) => JSON.parse(line).record).map((one) => `${one.kind} ${one.kind === 'post' ? one.id : one.about}`);
    assert.deepEqual([await ids(1), await ids(2)], [[`post ${FIRST}`, `fact ${FIRST}`], [`post ${SECOND}`, `fact ${SECOND}`]]);
    assert.equal(await readFile(folder.views.commit(1), 'utf8'), firstFile);
    assert.deepEqual((await readByAMember(folder)).received, ['published', 'later']);
  } finally {
    record.close();
  }
});

test("a member's heads older than its head at the mark are removed, and a read whose head was removed under it reads again through the newer mark", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await record.decide(() => postOf(SECOND, 'later'));
    let reads = 0;
    const unread = await readViews(folder, async (views) => {
      reads += 1;
      if (reads === 1) await publish(folder, record, { now });
      return { mark: views.mark.commit, unread: (await views.head(critic)).unread };
    });
    assert.deepEqual([reads, unread], [2, { mark: 2, unread: [FIRST.toString(), SECOND.toString()] }]);
    assert.deepEqual(await namesIn(folder.views.heads(critic)), ['2']);
  } finally {
    record.close();
  }
});

test("a read that listed a member's head before the publication that removed it reads again through the newer mark", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await record.decide(() => postOf(SECOND, 'later'));
    let listings = 0;
    const publishedOnceListed = async () => {
      listings += 1;
      if (listings === 1) await publish(folder, record, { now });
    };
    const unread = await readViews(folder, async (views) => ({ mark: views.mark.commit, unread: (await views.head(critic)).unread }), { afterListingTheHeads: publishedOnceListed });
    assert.deepEqual([listings, unread], [2, { mark: 2, unread: [FIRST.toString(), SECOND.toString()] }]);
  } finally {
    record.close();
  }
});

test("a member's head removed while the mark stays where it was is refused as a view the forwarder did not leave", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    const removedByAnother = () => rm(path.join(folder.views.heads(critic), '1'));
    const read = readViews(folder, async (views) => views.head(critic), { afterListingTheHeads: removedByAnother });
    await assert.rejects(read, (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /removed while the mark stayed at 1/.test(error.message));
  } finally {
    record.close();
  }
});

test('a refusal is published under its request once the mark covers its commit, and not before', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await record.decide(() => ({ outcome: 'refused', owner: builder, name: 'a.json', refusal: new BoardRefusal('not-granted', 'no') }));
    const refused = () => readViews(folder, async (views) => (await views.refusal(builder, 'a.json'))?.code);
    const stopOnceTheRefusalIsWritten = async () => {
      if (await isThere(folder.views.refusal(builder, 'a.json'))) throw new Error('stopped before the mark');
    };
    await assert.rejects(publish(folder, record, { now, progressed: stopOnceTheRefusalIsWritten }), /stopped before the mark/);
    assert.deepEqual([(await readMark(folder)).commit, await refused()], [1, undefined]);
    await publish(folder, record, { now });
    assert.equal(await refused(), 'not-granted');
  } finally {
    record.close();
  }
});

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
    await publish(folder, record, { now, syncFolder: spied, progressed: snapshotAtANewMark });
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

/** The file the owned view at `place` holds its current version in. */
async function versionFileOf(place) {
  const [version] = (await namesIn(place)).filter((name) => /^\d+$/.test(name));
  const [file] = (await namesIn(path.join(place, version))).filter((name) => name.endsWith('.json'));
  return path.join(place, version, file);
}
const garbled = async (file) => writeFile(file, 'garbage');
const CRITICS_FIRST_PAGE = (folder) => path.join(folder.views.source(CRITICS_POSTS), String(1));

test('a publication whose mark is damaged writes the mark again at the record\'s last commit, rather than refusing, and members read every post', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await garbled(await versionFileOf(folder.views.mark));
    await record.decide(() => postOf(SECOND, 'later'));
    assert.equal((await publish(folder, record, { now })).commit, 2);
    assert.deepEqual([(await readMark(folder)).commit, (await readByAMember(folder)).received], [2, ['published', 'later']]);
  } finally {
    record.close();
  }
});

for (const { damage, done } of [
  { damage: 'damaged', done: (folder) => versionFileOf(CRITICS_FIRST_PAGE(folder)).then(garbled) },
  { damage: 'lost', done: (folder) => rm(CRITICS_FIRST_PAGE(folder), { recursive: true }) },
]) {
  test(`a publication whose source's last page is ${damage} writes that source's pages again from the record, so its history holds every record`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      await publish(folder, record, { now });
      await done(folder);
      await record.decide(() => postOf(SECOND, 'later'));
      assert.equal((await publish(folder, record, { now })).commit, 2);
      assert.deepEqual((await readByAMember(folder)).received, ['published', 'later']);
    } finally {
      record.close();
    }
  });
}

test("a member's read of a board whose mark is lost while its record is there is refused bad-record naming the mark, and after the next publication members read every post", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await rm(folder.views.mark, { recursive: true });
    await assert.rejects(readByAMember(folder), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && error.message.includes(folder.views.mark));
    await publish(folder, record, { now });
    assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
  } finally {
    record.close();
  }
});

const CRITICS_HEAD = (folder) => path.join(folder.views.heads(critic), '1');
const FIRSTS_POST_LINK = (folder) => path.join(folder.views.links, `${FIRST}.post`);
for (const { view, damage } of [
  { view: 'commit file lost', damage: (folder) => rm(folder.views.commit(1)) },
  { view: 'commit file damaged', damage: (folder) => writeFile(folder.views.commit(1), 'garbage') },
  { view: 'post link lost', damage: (folder) => rm(FIRSTS_POST_LINK(folder)) },
  { view: 'post link pointing elsewhere', damage: async (folder) => {
    await rm(FIRSTS_POST_LINK(folder));
    await symlink('1.0.1', FIRSTS_POST_LINK(folder));
  } },
  { view: 'head lost', damage: (folder) => rm(CRITICS_HEAD(folder)) },
  { view: 'head damaged', damage: (folder) => writeFile(CRITICS_HEAD(folder), 'garbage') },
  { view: 'page lost', damage: (folder) => rm(CRITICS_FIRST_PAGE(folder), { recursive: true }) },
  { view: 'page damaged', damage: (folder) => versionFileOf(CRITICS_FIRST_PAGE(folder)).then(garbled) },
]) {
  test(`a check of a commit the mark covers makes a view of it that is ${view} equal to the record's again, so members read the commit whole`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      await publish(folder, record, { now });
      await damage(folder);
      assert.equal(await checkNext(folder, record, undefined, { now }), 1);
      assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
    } finally {
      record.close();
    }
  });
}

test("a check of a commit publishes no head of a member whose head at the mark is a later one", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await record.decide(() => postOf(SECOND, 'later'));
    await publish(folder, record, { now });
    assert.equal(await checkNext(folder, record, 2, { now }), 1);
    assert.deepEqual(await namesIn(folder.views.heads(critic)), ['2']);
  } finally {
    record.close();
  }
});

test('records whose commit no board records are told as damaged by the next check, whichever commit it is of, and members read every other record through it', async () => {
  for (const value of ['-5', '9223372036854775807', "'SECRET'"]) {
    const { folder, record } = await boardWithOnePost();
    try {
      await record.decide(() => postOf(SECOND, 'damaged'));
      await record.decide(() => postOf(THIRD, 'whole'));
      await publish(folder, record, { now });
      const byHand = new DatabaseSync(folder.record);
      byHand.exec(`UPDATE posts SET recorded_in = ${value} WHERE id = '${SECOND}'`);
      byHand.close();
      for (const commit of [3, 2, 1]) {
        assert.equal(await checkNext(folder, record, commit + 1, { now }), commit);
        assert.deepEqual((await readByAMember(folder)).received, ['published', undefined, 'whole'], `${value}, commit ${commit}`);
        await assert.rejects(readViews(folder, async (views) => (await views.message(SECOND)).post()), ({ code, message }) => code === 'bad-record' && message.includes(`${SECOND}`));
      }
    } finally {
      record.close();
    }
  }
});

test("a member's head lost while its only post's commit is none the board records is written again by the check of the first commit, as of a later one", async () => {
  for (const value of ['-5', '9223372036854775807']) {
    const { folder, record } = await boardWithOnePost();
    try {
      await record.decide(() => postOf(SECOND, 'to the builder', { from: critic, to: builder }));
      await publish(folder, record, { now });
      const byHand = new DatabaseSync(folder.record);
      byHand.exec(`UPDATE posts SET recorded_in = ${value} WHERE id = '${FIRST}'`);
      byHand.close();
      await rm(CRITICS_HEAD(folder));
      assert.equal(await checkNext(folder, record, 2, { now }), 1);
      assert.deepEqual(await namesIn(folder.views.heads(critic)), ['1'], value);
    } finally {
      record.close();
    }
  }
});

test("a post whose row was removed from the record by hand is refused, after the check of its commit, as a view asking again does not repair", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    const byHand = new DatabaseSync(folder.record);
    byHand.exec(`DELETE FROM posts WHERE id = '${FIRST}'`);
    byHand.close();
    assert.equal(await checkNext(folder, record, undefined, { now }), 1);
    await assert.rejects(readViews(folder, async (views) => (await views.message(FIRST)).post()), ({ code, message }) => code === 'bad-record' && /no longer holds what the view names.*asking again gives this answer/.test(message));
  } finally {
    record.close();
  }
});

test('a check of a commit whose views are whole writes nothing', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    const before = await entriesByFolder(folder);
    const synced = [];
    await checkNext(folder, record, undefined, { now, syncFolder: async (each) => synced.push(each) });
    assert.deepEqual([foldersThatGained(before, await entriesByFolder(folder)), synced], [[], []]);
  } finally {
    record.close();
  }
});

test("a member's read of its head is refused bad-record where its head is lost while its pages hold a post to it the mark covers, not read as no head", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await rm(CRITICS_HEAD(folder));
    await assert.rejects(readViews(folder, (views) => views.head(critic)), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /has no head/.test(error.message));
  } finally {
    record.close();
  }
});

test("a member's read of a message its head lists whose post is not linked is refused bad-record, not read as a message the board does not hold", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await rm(FIRSTS_POST_LINK(folder));
    await assert.rejects(readViews(folder, (views) => views.messageAsSeenBy(critic, FIRST)), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /post is not linked/.test(error.message));
    assert.equal((await readViews(folder, (views) => views.messageAsSeenBy(builder, FIRST))).post(), undefined, "the sender's head does not list it");
  } finally {
    record.close();
  }
});

/** The ids a listen as the critic is handed now, or that the read was refused. */
const criticsUnacknowledged = (folder) => readViews(folder, async (views) => ({ mark: views.mark.commit, unacknowledged: (await views.head(critic)).unacknowledged }))
  .catch((error) => (error instanceof BoardRefusal && error.code === 'bad-record' ? 'refused' : Promise.reject(error)));

for (const { loss, done } of [
  { loss: 'lost', done: (folder) => rm(folder.views.mark, { recursive: true }) },
  { loss: 'damaged', done: async (folder) => garbled(await versionFileOf(folder.views.mark)) },
]) {
  test(`a mark that is ${loss} is written again only at the record's last commit: members are refused until then, and never read an older board`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      await record.decide(() => ({ outcome: 'acknowledged', id: FIRST }));
      await publish(folder, record, { now });
      const whole = await criticsUnacknowledged(folder);
      await done(folder);
      const seen = [];
      await publish(folder, record, { now, progressed: async () => seen.push(await criticsUnacknowledged(folder)) });
      assert.deepEqual([whole, [...new Set(seen.map((each) => JSON.stringify(each)))], await criticsUnacknowledged(folder)], [
        { mark: 2, unacknowledged: [] },
        [JSON.stringify('refused'), JSON.stringify({ mark: 2, unacknowledged: [] })],
        { mark: 2, unacknowledged: [] },
      ]);
    } finally {
      record.close();
    }
  });
}

test('a lost mark is written again only once every commit is published again from the first, a commit with no views of its own among them', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await record.decide(() => postOf(SECOND, 'not yet published'));
    await record.decide(() => ({ outcome: 'acknowledged', id: FIRST }));
    await record.decide(() => postOf(THIRD, 'after the acknowledgement'));
    await rm(folder.views.mark, { recursive: true });
    await publish(folder, record, { now });
    assert.equal((await readMark(folder)).commit, 4);
    const read = await readViews(folder, async (views) => ({
      second: (await views.message(SECOND)).post()?.text,
      received: (await views.recordsAfter(CRITICS_POSTS, 0, 10)).map(({ record: each }) => each.text),
    }));
    assert.deepEqual(read, { second: 'not yet published', received: ['published', 'not yet published', 'after the acknowledgement'] });
  } finally {
    record.close();
  }
});

test('a page made again reads each commit its records come from once, whatever number of its records each holds', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    const many = ['01KCB6Y0P0000000000000000D', '01KCB6Y0P0000000000000000E', '01KCB6Y0P0000000000000000F'].map((id) => BoardId.parse(id));
    await record.decideAll(many.map((id) => () => postOf(id, `one of many ${id}`)));
    await record.decide(() => postOf(SECOND, 'the newest'));
    await publish(folder, record, { now });
    await rm(CRITICS_FIRST_PAGE(folder), { recursive: true });
    const reads = [];
    const counting = { ...record, commitNumber: () => record.commitNumber(), publication: (commit, options) => {
      reads.push(commit);
      return record.publication(commit, options);
    } };
    await checkNext(folder, counting, undefined, { now });
    assert.deepEqual([reads.toSorted(), (await readByAMember(folder)).received.length], [[1, 2, 3], 5]);
  } finally {
    record.close();
  }
});

test('the records of one source past a page size go on a second page, and a history read crosses the pages in place order', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    const ids = Array.from({ length: PAGE_SIZE }, (_, index) => BoardId.parse(`01KCB6Y0Q${String(index).padStart(17, '0')}`));
    await record.decideAll(ids.map((id, index) => () => postOf(id, `post ${index}`)));
    await publish(folder, record, { now });
    const pages = (await readdir(folder.views.source(CRITICS_POSTS))).filter((name) => /^\d+$/.test(name)).map(Number).sort((a, b) => a - b);
    const sizes = await Promise.all([0, 1].map(async (page) => record.sourcePage(CRITICS_POSTS, page, 2).length));
    const history = (await readViews(folder, (views) => views.recordsAfter(CRITICS_POSTS, 0, Infinity))).map(({ record: each }) => each.text);
    assert.deepEqual([pages.length, sizes, history.length, history[0], history[PAGE_SIZE - 1], history[PAGE_SIZE]], [2, [PAGE_SIZE, 1], PAGE_SIZE + 1, 'published', `post ${PAGE_SIZE - 2}`, `post ${PAGE_SIZE - 1}`]);
  } finally {
    record.close();
  }
});

test("a mark that names a commit past the record's last is taken as damaged and written again at the last commit", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now });
    await writeFile(await versionFileOf(folder.views.mark), JSON.stringify({ commit: 9 }));
    await record.decide(() => postOf(SECOND, 'after the mark was edited'));
    assert.equal((await publish(folder, record, { now })).commit, 2);
    assert.deepEqual([(await readMark(folder)).commit, (await readByAMember(folder)).received], [2, ['published', 'after the mark was edited']]);
  } finally {
    record.close();
  }
});

test("a record put back from an older copy under its views is read as that record once published: its history whole, and no message only the newer record held", async () => {
  const { folder, record } = await boardWithOnePost();
  let restored;
  try {
    const copy = `${folder.record}.copy`;
    await copyFile(folder.record, copy);
    await record.decide(() => postOf(SECOND, 'only in the newer record'));
    await record.decide(() => postOf(THIRD, 'only in the newer record too'));
    await publish(folder, record, { now });
    record.close();
    await copyFile(copy, folder.record);
    restored = openRecordForWriting(folder.record, { clock: virtualClock() });
    await restored.decide(() => postOf(BoardId.parse('01KCB6Y0P0000000000000000X'), 'decided after the copy was put back'));
    await publish(folder, restored, { now });
    for (let check = 0, previous; check < 2; check += 1) previous = await checkNext(folder, restored, previous, { now });
    const onlyInTheNewer = await readViews(folder, async (views) => [(await views.message(SECOND)).post(), (await views.message(THIRD)).post()]);
    assert.deepEqual([(await readByAMember(folder)).received, onlyInTheNewer], [['published', 'decided after the copy was put back'], [undefined, undefined]]);
  } finally {
    restored?.close();
  }
});

/**
 * A board whose views were published from a newer record that went on from commit 1 with SECOND, to
 * the builder, and whose record is then put back from a copy taken at commit 1, which goes on with
 * the critic's acknowledgement of FIRST, a commit with no records of its own and so no commit file.
 */
async function boardWithAnOlderRecordPutBack() {
  const { folder, record } = await boardWithOnePost();
  const copy = `${folder.record}.copy`;
  await publish(folder, record, { now });
  await copyFile(folder.record, copy);
  await record.decide(() => postOf(SECOND, 'only in the newer record', { from: critic, to: builder }));
  await publish(folder, record, { now });
  record.close();
  await copyFile(copy, folder.record);
  const restored = openRecordForWriting(folder.record, { clock: virtualClock() });
  await restored.decide(() => ({ outcome: 'acknowledged', id: FIRST }));
  return { folder, restored };
}

/** What the builder and the critic read: SECOND, the builder's unread, and the critic's unacknowledged. */
const readAfterThePutBack = (folder) => readViews(folder, async (views) => ({
  second: (await views.message(SECOND)).post()?.text,
  buildersUnread: (await views.head(builder)).unread,
  criticsUnacknowledged: (await views.head(critic)).unacknowledged,
}));
const AS_THE_RESTORED_RECORD = { second: undefined, buildersUnread: [], criticsUnacknowledged: [] };

test('a record put back from an older copy whose next commit holds no records of its own is read as that record: no member reads a message only the newer record held', async () => {
  const { folder, restored } = await boardWithAnOlderRecordPutBack();
  try {
    await publish(folder, restored, { now });
    for (let check = 0, previous; check < 2; check += 1) previous = await checkNext(folder, restored, previous, { now });
    assert.deepEqual(await readAfterThePutBack(folder), AS_THE_RESTORED_RECORD);
  } finally {
    restored.close();
  }
});

test('a lost mark over the views of another history is repaired by publishing the record again from the first commit, the other views set aside', async () => {
  const { folder, restored } = await boardWithAnOlderRecordPutBack();
  try {
    await rm(folder.views.mark, { recursive: true });
    await publish(folder, restored, { now });
    assert.deepEqual(await readAfterThePutBack(folder), AS_THE_RESTORED_RECORD);
  } finally {
    restored.close();
  }
});

test('views a publication wrote past the mark before it stopped are not kept when a record sharing the history up to the mark is put back', async () => {
  const { folder, record } = await boardWithOnePost();
  let restored;
  try {
    await publish(folder, record, { now });
    const copy = `${folder.record}.copy`;
    await copyFile(folder.record, copy);
    await record.decide(() => postOf(SECOND, 'only in the newer record', { from: critic, to: builder }));
    const stopBeforeTheMark = async () => {
      if (await isThere(path.join(folder.views.heads(builder), '2'))) throw new Error('stopped before the mark');
    };
    await assert.rejects(publish(folder, record, { now, progressed: stopBeforeTheMark }), /stopped before the mark/);
    record.close();
    await copyFile(copy, folder.record);
    restored = openRecordForWriting(folder.record, { clock: virtualClock() });
    await restored.decide(() => ({ outcome: 'acknowledged', id: FIRST }));
    await publish(folder, restored, { now });
    assert.deepEqual(await readAfterThePutBack(folder), AS_THE_RESTORED_RECORD);
  } finally {
    restored?.close();
  }
});

test('neither a publication nor a check writes a view while another connection holds the record', async () => {
  const { folder, record } = await boardWithOnePost();
  const another = openRecordForWriting(folder.record, { clock: virtualClock() });
  try {
    await another.whileHeld(() => assert.rejects(publish(folder, record, { now }), RecordUnavailable));
    assert.deepEqual(await readByAMember(folder), NOTHING);
    await publish(folder, record, { now });
    await rm(CRITICS_FIRST_PAGE(folder), { recursive: true });
    await another.whileHeld(() => assert.rejects(checkNext(folder, record, undefined, { now }), RecordUnavailable));
    assert.equal(await isThere(CRITICS_FIRST_PAGE(folder)), false);
    await checkNext(folder, record, undefined, { now });
    assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
  } finally {
    another.close();
    record.close();
  }
});

test('a board whose record is being made reads as one holding nothing, the views of the record before gone, until the record is there', async () => {
  const { folder, record } = await boardWithOnePost();
  await publish(folder, record, { now });
  record.close();
  await rm(folder.record);
  const read = [];
  const progressed = async () => read.push(await readByAMember(folder));
  await recordMadeWhereThereIsNone(folder, { clock: virtualClock(), progressed });
  assert.ok(read.length > 0);
  assert.deepEqual([...read, await readByAMember(folder)], Array(read.length + 1).fill(NOTHING));
});
