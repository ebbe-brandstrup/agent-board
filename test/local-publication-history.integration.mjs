import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { copyFile, rm } from 'node:fs/promises';
import { checkNext, publish } from '../src/local/publication.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { readViews } from '../src/local/view-reads.mjs';
import { BoardId } from '../src/ids.mjs';
import { virtualClock } from './support/values/clock.mjs';
import path from 'node:path';
import { FIRST, SECOND, THIRD, boardWithOnePost, builder, critic, isThere, publicationStamp, postOf, readByAMember } from './support/places/local/published-board.mjs';

/*
 * The local publication, against a real record and real folders: another history: a record put back from an older
 * copy, a lost mark over another history's views, and views written past the mark before a stop.
 */

/**
 * A board whose views were published from a newer record that went on from commit 1 with SECOND, to
 * the builder, and whose record is then put back from a copy taken at commit 1, which goes on with
 * the critic's acknowledgement of FIRST, a commit with no records of its own.
 */
async function boardWithAnOlderRecordPutBack() {
  const { folder, record } = await boardWithOnePost();
  const copy = `${folder.record}.copy`;
  await publish(folder, record, { now: publicationStamp });
  await copyFile(folder.record, copy);
  await record.decide(() => postOf(SECOND, 'only in the newer record', { from: critic, to: builder }));
  await publish(folder, record, { now: publicationStamp });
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

test("a record put back from an older copy under its views is read as that record once published: its history whole, and no message only the newer record held", async () => {
  const { folder, record } = await boardWithOnePost();
  let restored;
  try {
    const copy = `${folder.record}.copy`;
    await copyFile(folder.record, copy);
    await record.decide(() => postOf(SECOND, 'only in the newer record'));
    await record.decide(() => postOf(THIRD, 'only in the newer record too'));
    await publish(folder, record, { now: publicationStamp });
    record.close();
    await copyFile(copy, folder.record);
    restored = openRecordForWriting(folder.record, { clock: virtualClock() });
    await restored.decide(() => postOf(BoardId.parse('01KCB6Y0P0000000000000000X'), 'decided after the copy was put back'));
    await publish(folder, restored, { now: publicationStamp });
    for (let check = 0, previous; check < 2; check += 1) previous = await checkNext(folder, restored, previous, { now: publicationStamp });
    const onlyInTheNewer = await readViews(folder, async (views) => [(await views.message(SECOND)).post(), (await views.message(THIRD)).post()]);
    assert.deepEqual([(await readByAMember(folder)).received, onlyInTheNewer], [['published', 'decided after the copy was put back'], [undefined, undefined]]);
  } finally {
    restored?.close();
  }
});

test('a record put back from an older copy whose next commit holds no records of its own is read as that record: no member reads a message only the newer record held', async () => {
  const { folder, restored } = await boardWithAnOlderRecordPutBack();
  try {
    await publish(folder, restored, { now: publicationStamp });
    for (let check = 0, previous; check < 2; check += 1) previous = await checkNext(folder, restored, previous, { now: publicationStamp });
    assert.deepEqual(await readAfterThePutBack(folder), AS_THE_RESTORED_RECORD);
  } finally {
    restored.close();
  }
});

test("the views say whether a commit is of the record's history by the record's token for it, a commit that recorded no message among them, and one past the mark is not", async () => {
  const { folder, restored } = await boardWithAnOlderRecordPutBack();
  try {
    await publish(folder, restored, { now: publicationStamp });
    const through = { commit: 2, token: restored.commitToken(2) };
    const isOfThisHistory = (each) => readViews(folder, (views) => views.isOfThisHistory(each));
    assert.deepEqual(await Promise.all([through, { ...through, token: '0'.repeat(32) }, { ...through, commit: 3 }].map(isOfThisHistory)), [true, false, false]);
  } finally {
    restored.close();
  }
});

test('a lost mark over the views of another history is repaired by publishing the record again from the first commit, the other views set aside', async () => {
  const { folder, restored } = await boardWithAnOlderRecordPutBack();
  try {
    await rm(folder.views.mark, { recursive: true });
    await publish(folder, restored, { now: publicationStamp });
    assert.deepEqual(await readAfterThePutBack(folder), AS_THE_RESTORED_RECORD);
  } finally {
    restored.close();
  }
});

test('views a publication wrote past the mark before it stopped are not kept when a record sharing the history up to the mark is put back', async () => {
  const { folder, record } = await boardWithOnePost();
  let restored;
  try {
    await publish(folder, record, { now: publicationStamp });
    const copy = `${folder.record}.copy`;
    await copyFile(folder.record, copy);
    await record.decide(() => postOf(SECOND, 'only in the newer record', { from: critic, to: builder }));
    const stopBeforeTheMark = async () => {
      if (await isThere(path.join(folder.views.heads(builder), '2'))) throw new Error('stopped before the mark');
    };
    await assert.rejects(publish(folder, record, { now: publicationStamp, progressed: stopBeforeTheMark }), /stopped before the mark/);
    record.close();
    await copyFile(copy, folder.record);
    restored = openRecordForWriting(folder.record, { clock: virtualClock() });
    await restored.decide(() => ({ outcome: 'acknowledged', id: FIRST }));
    await publish(folder, restored, { now: publicationStamp });
    assert.deepEqual(await readAfterThePutBack(folder), AS_THE_RESTORED_RECORD);
  } finally {
    restored?.close();
  }
});
