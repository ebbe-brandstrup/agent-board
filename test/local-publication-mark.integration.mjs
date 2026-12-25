import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { checkNext, publish } from '../src/local/publication.mjs';
import { readMark, readViews } from '../src/local/view-reads.mjs';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { ALL_OF_IT, criticsFirstPage, CRITICS_POSTS, FIRST, SECOND, THIRD, boardWithOnePost, criticsUnacknowledged, garbled, publicationStamp, postOf, readByAMember, versionFileOf } from './support/places/local/published-board.mjs';

/*
 * The local publication, against a real record and real folders: the mark: damaged, lost or past the record's last
 * commit, written again only at the record's last commit, and a source's damaged last page or a page made again.
 */

test('a publication whose mark is damaged writes the mark again at the record\'s last commit, rather than refusing, and members read every post', async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await garbled(await versionFileOf(folder.views.mark));
    await record.decide(() => postOf(SECOND, 'later'));
    assert.equal((await publish(folder, record, { now: publicationStamp })).commit, 2);
    assert.deepEqual([(await readMark(folder)).commit, (await readByAMember(folder)).received], [2, ['published', 'later']]);
  } finally {
    record.close();
  }
});

for (const { damage, done } of [
  { damage: 'damaged', done: (folder) => versionFileOf(criticsFirstPage(folder)).then(garbled) },
  { damage: 'lost', done: (folder) => rm(criticsFirstPage(folder), { recursive: true }) },
]) {
  test(`a publication whose source's last page is ${damage} writes that source's pages again from the record, so its history holds every record`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      await publish(folder, record, { now: publicationStamp });
      await done(folder);
      await record.decide(() => postOf(SECOND, 'later'));
      assert.equal((await publish(folder, record, { now: publicationStamp })).commit, 2);
      assert.deepEqual((await readByAMember(folder)).received, ['published', 'later']);
    } finally {
      record.close();
    }
  });
}

test("a member's read of a board whose mark is lost while its record is there is refused bad-record naming the mark, and after the next publication members read every post", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await rm(folder.views.mark, { recursive: true });
    await assert.rejects(readByAMember(folder), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && error.message.includes(folder.views.mark));
    await publish(folder, record, { now: publicationStamp });
    assert.deepEqual(await readByAMember(folder), ALL_OF_IT);
  } finally {
    record.close();
  }
});

for (const { loss, done } of [
  { loss: 'lost', done: (folder) => rm(folder.views.mark, { recursive: true }) },
  { loss: 'damaged', done: async (folder) => garbled(await versionFileOf(folder.views.mark)) },
]) {
  test(`a mark that is ${loss} is written again only at the record's last commit: members are refused until then, and never read an older board`, async () => {
    const { folder, record } = await boardWithOnePost();
    try {
      await record.decide(() => ({ outcome: 'acknowledged', id: FIRST }));
      await publish(folder, record, { now: publicationStamp });
      const whole = await criticsUnacknowledged(folder);
      await done(folder);
      const seen = [];
      await publish(folder, record, { now: publicationStamp, progressed: async () => seen.push(await criticsUnacknowledged(folder)) });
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
    await publish(folder, record, { now: publicationStamp });
    await record.decide(() => postOf(SECOND, 'not yet published'));
    await record.decide(() => ({ outcome: 'acknowledged', id: FIRST }));
    await record.decide(() => postOf(THIRD, 'after the acknowledgement'));
    await rm(folder.views.mark, { recursive: true });
    await publish(folder, record, { now: publicationStamp });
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
    await publish(folder, record, { now: publicationStamp });
    await rm(criticsFirstPage(folder), { recursive: true });
    const reads = [];
    const counting = { ...record, commitNumber: () => record.commitNumber(), publication: (commit, options) => {
      reads.push(commit);
      return record.publication(commit, options);
    } };
    await checkNext(folder, counting, undefined, { now: publicationStamp });
    assert.deepEqual([reads.toSorted(), (await readByAMember(folder)).received.length], [[1, 2, 3], 5]);
  } finally {
    record.close();
  }
});

test("a mark that names a commit past the record's last is taken as damaged and written again at the last commit", async () => {
  const { folder, record } = await boardWithOnePost();
  try {
    await publish(folder, record, { now: publicationStamp });
    await writeFile(await versionFileOf(folder.views.mark), JSON.stringify({ commit: 9 }));
    await record.decide(() => postOf(SECOND, 'after the mark was edited'));
    assert.equal((await publish(folder, record, { now: publicationStamp })).commit, 2);
    assert.deepEqual([(await readMark(folder)).commit, (await readByAMember(folder)).received], [2, ['published', 'after the mark was edited']]);
  } finally {
    record.close();
  }
});
