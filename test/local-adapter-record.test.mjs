import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { DECISION_BOUND_MS } from '../src/forwarder/submission.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { ASKS, parseRequestFileName } from '../src/forwarder/requests.mjs';
import { scratchFolders } from './scratch.mjs';
import { systemTiming } from './clock.mjs';

const newScratch = scratchFolders('board-held-');

/** How long other work may go without running while a command waits; far below a busy wait's second. */
const LONGEST_STALL_MS = 300;

test('a command that finds the record held waits on the clock, letting other work run, and refuses no-board once its bound has passed', async () => {
  const root = path.join(await newScratch(), 'board');
  await mkdir(root);
  openRecordForWriting(boardFolder(root).record).close();
  const { DatabaseSync } = await loadSqlite();
  const holder = new DatabaseSync(boardFolder(root).record);
  holder.exec('BEGIN EXCLUSIVE');
  let [last, longestStall] = [Date.now(), 0];
  const ticking = setInterval(() => {
    longestStall = Math.max(longestStall, Date.now() - last);
    last = Date.now();
  }, 5);
  const started = Date.now();
  try {
    await assert.rejects(openLocalBoard(root, systemTiming).facts(BoardId.fresh()), (error) => error.code === 'no-board');
  } finally {
    clearInterval(ticking);
    holder.exec('ROLLBACK');
    holder.close();
  }
  const waited = Date.now() - started;
  assert.ok(longestStall < LONGEST_STALL_MS, `other work went ${longestStall} ms without running`);
  assert.ok(waited >= DECISION_BOUND_MS && waited < DECISION_BOUND_MS + LONGEST_STALL_MS, `${waited} ms`);
});

test("a taken message's acknowledgement is a request in its recipient's outbox, and the message is not taken again while it waits", async () => {
  const root = path.join(await newScratch(), 'board');
  await mkdir(root);
  const folder = boardFolder(root);
  const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
  const id = BoardId.fresh();
  const at = new Date().toISOString();
  const record = openRecordForWriting(folder.record);
  await record.decide(() => ({ outcome: 'recorded', records: [newPost({ id, from: builder, to: critic, text: 'take me', verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: builder, at })] }));
  record.close();
  const board = openLocalBoard(root, systemTiming);
  const taken = await board.take(critic, { timeout: 0 });
  assert.equal(taken.message.id.toString(), id.toString());
  await taken.ack();
  const asked = (await readdir(folder.outbox(critic))).map((name) => parseRequestFileName(name));
  assert.deepEqual(asked.map(({ message, fact }) => [message.toString(), fact]), [[id.toString(), ASKS.acknowledge]]);
  assert.equal(await board.take(critic, { timeout: 0 }), undefined);
});
