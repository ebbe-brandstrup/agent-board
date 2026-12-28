import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { syncFolder } from '../src/local/files.mjs';
import { checkNext, publish } from '../src/local/publication.mjs';
import { threadShown } from '../src/thread-answers.mjs';
import { readViews } from '../src/local/view-reads.mjs';
import { ALL_OF_IT, boardWithOnePost, critic, CRITICS_POSTS, FIRST, isThere, postOf, publicationStamp, readByAMember, SECOND, THIRD } from './support/places/local/published-board.mjs';

/*
 * The local publication, against a real record and real folders: views another process takes away while a
 * publication or a check writes them.
 */

/** The options of a publication or a check that has `act` run once, at the first report of progress or sync of a folder that `isTheMoment` holds of, before the work goes on. */
function actingOnce(act, isTheMoment) {
  let reports = 0;
  let acted = false;
  const at = async (moment) => {
    if (acted || !isTheMoment(moment)) return;
    acted = true;
    await act();
  };
  return {
    acted: () => acted,
    options: {
      now: publicationStamp,
      progressed: async () => {
        reports += 1;
        await at({ reports });
      },
      syncFolder: async (synced) => {
        await at({ synced });
        await syncFolder(synced);
      },
    },
  };
}

const removed = (folder) => rm(folder.views.root, { recursive: true });

/** Removes every folder of the board's views, wherever they are made or kept. */
async function everyViewsFolderRemoved(folder) {
  for (const name of await readdir(folder.root)) if (/^\.?views/.test(name)) await rm(path.join(folder.root, name), { recursive: true, force: true });
}

/** A board of three posts to the critic, one a commit, published, whose mark is then lost, so the next publication is from the first commit. */
async function boardToPublishAgain() {
  const { folder, record } = await boardWithOnePost();
  for (const [id, text] of [[SECOND, 'later'], [THIRD, 'last']]) await record.decide(() => postOf(id, text));
  await publish(folder, record, { now: publicationStamp });
  await rm(folder.views.mark, { recursive: true });
  return { folder, record };
}
const ALL_THREE = ['published', 'later', 'last'];

test('views published again from the first commit are in their place whole or not at all, at every step', async () => {
  const { folder, record } = await boardToPublishAgain();
  try {
    const seen = new Set();
    const looked = async () => seen.add(await isThere(folder.views.root) ? JSON.stringify((await readByAMember(folder)).received) : 'none there');
    await publish(folder, record, { now: publicationStamp, progressed: looked });
    assert.deepEqual([...seen], ['none there', JSON.stringify(ALL_THREE)]);
  } finally {
    record.close();
  }
});

test('views being published again, whose folder is taken away between two commits, are published from the first again, rather than put in place without what was taken', async () => {
  const { folder, record } = await boardToPublishAgain();
  try {
    let commitFiles = 0;
    const onceTheSecondCommitsFileIsWritten = ({ synced, reports }) => {
      if (synced !== undefined && path.basename(synced) === 'commits') commitFiles += 1;
      return reports !== undefined && commitFiles === 2;
    };
    const { acted, options } = actingOnce(() => everyViewsFolderRemoved(folder), onceTheSecondCommitsFileIsWritten);
    assert.equal((await publish(folder, record, options)).commit, 3);
    assert.equal(acted(), true);
    assert.deepEqual((await readByAMember(folder)).received, ALL_THREE);
  } finally {
    record.close();
  }
});

test('a read under way as the views are set aside and others take their place is answered from the ones in place, not from what it missed between', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    let reads = 0;
    const answered = await readViews(folder, async (views) => {
      reads += 1;
      if (reads > 1) return (await views.head(critic)).unread;
      let missed;
      await rm(folder.views.mark, { recursive: true });
      await publish(folder, record, { now: publicationStamp, progressed: async () => { missed ??= (await views.head(critic)).unread; } });
      assert.deepEqual(missed, [], 'the read finds nothing while no views are in place');
      return missed;
    });
    assert.deepEqual([reads, answered], [2, ALL_OF_IT.unread]);
  } finally {
    record.close();
  }
});

test('a read that refuses what it does not find, as a thread is refused, starts again where the views were set aside under it, rather than refusing a thread the board holds', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    const threadRead = async (views) => {
      const messages = [];
      for (const id of await views.postsEverIn(FIRST)) messages.push({ id, ...await views.message(id) });
      return threadShown(critic, FIRST, messages);
    };
    const refusals = [];
    const posts = await readViews(folder, async (views) => {
      if (refusals.length > 0) return threadRead(views);
      await rm(folder.views.mark, { recursive: true });
      await publish(folder, record, { now: publicationStamp, progressed: async () => { if (refusals.length === 0) refusals.push(await threadRead(views).catch((error) => error)); } });
      throw refusals[0];
    });
    assert.deepEqual([refusals.map(({ code }) => code), posts.map(({ id }) => id.toString())], [['unknown-thread'], [FIRST.toString()]]);
  } finally {
    record.close();
  }
});

test('a read that began and ended with no views in place gives nothing it read of views that were there between', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    const away = path.join(folder.root, 'views-away');
    await rename(folder.views.root, away);
    let isPutBack = false;
    const putBackAsTheMarkIsRead = { ...folder, get record() {
      if (!isPutBack) renameSync(away, folder.views.root);
      isPutBack = true;
      return folder.record;
    } };
    let reads = 0;
    await assert.rejects(readViews(putBackAsTheMarkIsRead, async (views) => {
      reads += 1;
      const { unread } = await views.head(critic);
      await rename(folder.views.root, away);
      return unread;
    }), ({ code }) => code === 'bad-record');
    assert.equal(reads, 1);
  } finally {
    record.close();
  }
});

for (const [what, { code, attemptedTo }] of Object.entries({
  'the disk is full': { code: 'ENOSPC', attemptedTo: 'fsync' },
  'the disk fails': { code: 'EIO', attemptedTo: 'fsync' },
})) {
  test(`a publication from the first commit that fails as ${what} leaves none of the views it was making, so they hold no space`, async () => {
    const { folder, record } = await boardToPublishAgain();
    try {
      let commitFiles = 0;
      const failing = async (synced) => {
        if (path.basename(synced) === 'commits') commitFiles += 1;
        if (commitFiles === 2) throw Object.assign(new Error(`${code}: ${attemptedTo}`), { code, syscall: attemptedTo, path: synced });
        await syncFolder(synced);
      };
      await assert.rejects(publish(folder, record, { now: publicationStamp, syncFolder: failing }), (error) => error.code === code);
      assert.deepEqual((await readdir(folder.root)).filter((name) => /^\.?views/.test(name)), []);
      await publish(folder, record, { now: publicationStamp });
      assert.deepEqual((await readByAMember(folder)).received, ALL_THREE);
    } finally {
      record.close();
    }
  });
}

for (const [moment, isTheMoment] of Object.entries({
  'as the folder its commit file goes in is made': (folder) => ({ synced }) => synced === folder.views.root,
  "as the folders its members' pages go in are made": (folder) => ({ synced }) => synced === path.dirname(folder.views.source(CRITICS_POSTS)),
  'between two of its links': () => ({ reports }) => reports === 4,
})) {
  test(`a publication under which the views folder is removed ${moment} publishes every view again, so members read the board whole`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      const { acted, options } = actingOnce(() => removed(folder), isTheMoment(folder));
      assert.equal((await publish(folder, record, options)).commit, 1);
      assert.equal(acted(), true);
      assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
    } finally {
      record.close();
    }
  });
}

test('a publication of a commit after the mark, under which the views folder is removed before it writes a view of the commit, publishes every commit again, rather than writing the mark over the views before it that are gone', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await record.decide(() => postOf(SECOND, 'later'));
    const { acted, options } = actingOnce(() => removed(folder), ({ reports }) => reports === 2);
    assert.equal((await publish(folder, record, options)).commit, 2);
    assert.equal(acted(), true);
    assert.deepEqual((await readByAMember(folder)).received, ['published', 'later']);
  } finally {
    record.close();
  }
});

for (const [loss, lost] of Object.entries({
  'the views folder removed before it': { before: removed, isTheMoment: () => () => false },
  'the views folder removed as it writes a lost link again': {
    before: (folder) => rm(folder.views.links, { recursive: true }),
    isTheMoment: (folder) => ({ synced }) => synced === folder.views.links,
  },
})) {
  test(`a check that finds ${loss} publishes every view again, so members read the board whole`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      await publish(folder, record, { now: publicationStamp });
      await lost.before(folder);
      const { options } = actingOnce(() => removed(folder), lost.isTheMoment(folder));
      assert.equal(await checkNext(folder, record, undefined, options), 1);
      assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
    } finally {
      record.close();
    }
  });
}

test('a file in the place of a folder of the views, which no view can be written in, is set aside with them, and the views are published again', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await rm(path.join(folder.views.root, 'commits'), { recursive: true });
    await writeFile(path.join(folder.views.root, 'commits'), 'not a folder');
    assert.equal(await checkNext(folder, record, undefined, { now: publicationStamp }), 1);
    assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
  } finally {
    record.close();
  }
});

test('views taken away at every step, the ones being made too, are refused bad-record after a bounded number of tries, saying so, rather than written for ever; and the publication after they are left alone is whole', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    const takingAway = () => everyViewsFolderRemoved(folder);
    await assert.rejects(publish(folder, record, { now: publicationStamp, progressed: takingAway }), ({ code, message }) => code === 'bad-record' && message.includes(folder.views.root) && /taken away/.test(message));
    await publish(folder, record, { now: publicationStamp });
    assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
  } finally {
    record.close();
  }
});

test('a publication on a board whose folder is removed under it is refused no-board, and makes no board again', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    let reports = 0;
    const removing = async () => {
      reports += 1;
      if (reports === 3) await rm(folder.root, { recursive: true, force: true });
    };
    await assert.rejects(publish(folder, record, { now: publicationStamp, progressed: removing }), ({ code }) => code === 'no-board');
    assert.equal(await isThere(folder.root), false);
  } finally {
    record.close();
  }
});
