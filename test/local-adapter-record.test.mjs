import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DECISION_BOUND_MS, openLocalBoard } from '../src/local/adapter.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { BoardId } from '../src/ids.mjs';

/** How long other work may go without running while a command waits; far below a busy wait's second. */
const LONGEST_STALL_MS = 300;

test('a command that finds the record held waits on the clock, letting other work run, and refuses no-board once its bound has passed', async () => {
  const root = path.join(await mkdtemp(path.join(tmpdir(), 'board-held-')), 'board');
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
    await assert.rejects(openLocalBoard(root).facts(BoardId.fresh()), (error) => error.code === 'no-board');
  } finally {
    clearInterval(ticking);
    holder.exec('ROLLBACK');
    holder.close();
  }
  const waited = Date.now() - started;
  assert.ok(longestStall < LONGEST_STALL_MS, `other work went ${longestStall} ms without running`);
  assert.ok(waited >= DECISION_BOUND_MS && waited < DECISION_BOUND_MS + LONGEST_STALL_MS, `${waited} ms`);
});
