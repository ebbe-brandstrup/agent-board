import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { syncFolder } from '../src/local/files.mjs';
import { checkNext, publish } from '../src/local/publication.mjs';
import { ALL_OF_IT, boardWithOnePost, CRITICS_POSTS, isThere, postOf, publicationStamp, readByAMember, SECOND } from './support/places/local/published-board.mjs';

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

test('views taken away at every step are refused bad-record after a bounded number of tries, saying so, rather than written for ever; and the publication after they are left alone is whole', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    const takingAway = () => rm(folder.views.root, { recursive: true, force: true });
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
