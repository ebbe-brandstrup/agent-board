import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { BoardId } from '../src/ids.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { localReturnStore } from '../src/local/returning.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { systemTiming } from './support/values/clock.mjs';

/* The returned facts of a local board, as its forwarder appends them in the record itself. */

const [builder, critic, lead] = ['run/builder', 'run/critic', 'run/lead'].map((id) => MemberId.parse(id));
const AT = '2026-12-25T10:00:00.000Z';
const newScratch = scratchFolders('board-returning-');
const idOf = (index) => BoardId.parse(`01JF${String(index).padStart(22, '0')}`);

/** A record holding `count` delivered posts to the critic, and the store that returns them. */
async function mailboxOf(count) {
  const record = openRecordForWriting(path.join(await newScratch(), 'record.sqlite'), { clock: systemTiming.clock });
  const delivered = Array.from({ length: count }, (_, index) => idOf(index)).flatMap((id) => [
    newPost({ id, from: builder, to: critic, text: 'x', verifiedBy: 'grants-alone', at: AT, threadOf: () => undefined }),
    newFact({ fact: 'delivered', about: id, by: builder, at: AT }),
  ]);
  await record.decide(() => ({ outcome: 'recorded', records: delivered }));
  const faults = [];
  return { record, faults, store: localReturnStore({ record, sayFault: (at) => faults.push(at) }) };
}

/** The returned facts of the critic's messages `ids`, each with its message, as the forwarder's pass decides them. */
const returnsOf = (ids) => ids.map((id) => ({ fact: newFact({ fact: 'returned', about: id, by: critic, at: AT, successor: lead }), message: { id, to: critic } }));

test("the forwarder's progress is told after each member whose unread messages are listed, and after each commit of returns", async () => {
  const { record, store } = await mailboxOf(501);
  let listed = 0;
  const unread = await store.unreadOf([critic, lead], async () => {
    listed += 1;
  });
  assert.deepEqual([listed, unread.length], [2, 501]);
  const leftAtEachReport = [];
  const written = await store.append(returnsOf(unread.map(({ id }) => id)), async () => {
    leftAtEachReport.push([record.commitNumber(), record.unreadTo(critic).length]);
  });
  assert.deepEqual([written, leftAtEachReport], [501, [[2, 1], [3, 0]]]);
  record.close();
});

test('a return the record cannot take is said, and those beside it are recorded', async () => {
  const { record, faults, store } = await mailboxOf(2);
  const unheld = idOf(9);
  assert.equal(await store.append(returnsOf([idOf(0), unheld, idOf(1)]), async () => {}), 2);
  assert.deepEqual([faults, record.unreadTo(critic)], [[`the returned fact of ${unheld}`], []]);
  record.close();
});
