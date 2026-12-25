import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { BoardId } from '../src/ids.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { localReturnStore } from '../src/local/returning.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { returnedFacts } from '../src/forwarder/returning.mjs';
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

test("a long mailbox is returned in commits of at most five hundred messages, the forwarder's progress told after each", async () => {
  const { record, store } = await mailboxOf(1001);
  const unread = await store.unreadOf([critic], async () => {});
  const leftAtEachCommit = [];
  const written = await store.append(returnedFacts({ unread, successor: lead, now: AT }).map((fact) => ({ fact })), async () => {
    leftAtEachCommit.push([record.commitNumber(), record.unreadTo(critic).length]);
  });
  assert.deepEqual([written, leftAtEachCommit], [1001, [[2, 501], [3, 1], [4, 0]]]);
  record.close();
});

test('a return the record cannot take is said, and those beside it are recorded', async () => {
  const { record, faults, store } = await mailboxOf(2);
  const unheld = idOf(9);
  const facts = returnedFacts({ unread: [idOf(0), unheld, idOf(1)].map((id) => ({ id, to: critic })), successor: lead, now: AT });
  assert.equal(await store.append(facts.map((fact) => ({ fact })), async () => {}), 2);
  assert.deepEqual([faults, record.unreadTo(critic)], [[`the returned fact of ${unheld}`], []]);
  record.close();
});
