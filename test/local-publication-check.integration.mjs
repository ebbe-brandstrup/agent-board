import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkNext, publish } from '../src/local/publication.mjs';
import { readViews } from '../src/local/view-reads.mjs';
import { ALL_OF_IT, criticsFirstPage, criticsHead, DatabaseSync, FIRST, firstsPostLink, SECOND, THIRD, boardWithOnePost, builder, critic, garbled, namesIn, publicationStamp, postOf, readByAMember, versionFileOf } from './support/places/local/published-board.mjs';

/*
 * The local publication, against a real record and real folders: the check of committed views: a view made equal
 * to the record's again, no head a later one replaced, and records no commit of the board's holds.
 */

for (const { view, damage } of [
  { view: 'commit file lost', damage: (folder) => rm(folder.views.commit(1)) },
  { view: 'commit file damaged', damage: (folder) => writeFile(folder.views.commit(1), 'garbage') },
  { view: 'post link lost', damage: (folder) => rm(firstsPostLink(folder)) },
  { view: 'fact link lost', damage: (folder) => rm(path.join(folder.views.links, `${FIRST}.delivered`)) },
  { view: 'post link pointing elsewhere', damage: async (folder) => {
    await rm(firstsPostLink(folder));
    await symlink('1.0.1', firstsPostLink(folder));
  } },
  { view: 'head lost', damage: (folder) => rm(criticsHead(folder)) },
  { view: 'head damaged', damage: (folder) => writeFile(criticsHead(folder), 'garbage') },
  { view: 'page lost', damage: (folder) => rm(criticsFirstPage(folder), { recursive: true }) },
  { view: 'page damaged', damage: (folder) => versionFileOf(criticsFirstPage(folder)).then(garbled) },
]) {
  test(`a check of a commit the mark covers makes a view of it that is ${view} equal to the record's again, so members read the commit whole`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      await publish(folder, record, { now: publicationStamp });
      await damage(folder);
      assert.equal(await checkNext(folder, record, undefined, { now: publicationStamp }), 1);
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
    await publish(folder, record, { now: publicationStamp });
    assert.equal(await checkNext(folder, record, 2, { now: publicationStamp }), 1);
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
      await publish(folder, record, { now: publicationStamp });
      const byHand = new DatabaseSync(folder.record);
      byHand.exec(`UPDATE posts SET recorded_in = ${value} WHERE id = '${SECOND}'`);
      byHand.close();
      for (const commit of [3, 2, 1]) {
        assert.equal(await checkNext(folder, record, commit + 1, { now: publicationStamp }), commit);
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
      await publish(folder, record, { now: publicationStamp });
      const byHand = new DatabaseSync(folder.record);
      byHand.exec(`UPDATE posts SET recorded_in = ${value} WHERE id = '${FIRST}'`);
      byHand.close();
      await rm(criticsHead(folder));
      assert.equal(await checkNext(folder, record, 2, { now: publicationStamp }), 1);
      assert.deepEqual(await namesIn(folder.views.heads(critic)), ['1'], value);
    } finally {
      record.close();
    }
  }
});

test("a post whose row was removed from the record by hand is refused, after the check of its commit, as a view asking again does not repair", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    const byHand = new DatabaseSync(folder.record);
    byHand.exec(`DELETE FROM posts WHERE id = '${FIRST}'`);
    byHand.close();
    assert.equal(await checkNext(folder, record, undefined, { now: publicationStamp }), 1);
    await assert.rejects(readViews(folder, async (views) => (await views.message(FIRST)).post()), ({ code, message }) => code === 'bad-record' && /no longer holds what the view names.*asking again gives this answer/.test(message));
  } finally {
    record.close();
  }
});
