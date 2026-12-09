import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf } from '../src/local/board-folders.mjs';
import { commitWakeRecord, readWakeRecord } from '../src/local/wake-records.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, lastWakeOf, serialiseWakeRecord, withWake } from '../src/wake-record.mjs';
import { scratchFolders } from './scratch.mjs';
import { boundedClock, virtualClock } from './clock.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

const newFolder = scratchFolders('wake-records-');
const ONE_MINUTE = 60_000;
/** The clock of the cases that meet no other process holding the file, so never wait on it. */
const idle = virtualClock();
const session = SessionId.parse('the-session');
const wokenAt = (at) => withWake(EMPTY_WAKE_RECORD, { session, ids: [], at }, new Set());
/** The own folders of a member of a fresh board whose grants name no user, which every process may touch. */
const newOwnFolders = async () => ownFoldersOf(boardFolder(await newFolder()), MemberId.parse('run/critic'));

test('a commit on a version that other commits have since passed over is refused, however many came between', async () => {
  const own = await newOwnFolders();
  const read = () => readWakeRecord(own, { clock: idle });
  const commitAt = async (at) => commitWakeRecord(own, (await read()).version, wokenAt(at), { clock: idle });
  const beforeAny = await read();
  assert.equal(await commitAt(1), true);
  const afterOne = await read();
  for (const at of [2, 3]) assert.equal(await commitAt(at), true);
  for (const stale of [beforeAny, afterOne]) assert.equal(await commitWakeRecord(own, stale.version, wokenAt(9), { clock: idle }), false, String(stale.version));
  assert.equal(lastWakeOf((await read()).record), 3);
});

test("a commit goes through while another of the member's processes is stopped in the middle of reading the record", async () => {
  const own = await newOwnFolders();
  assert.equal(await commitWakeRecord(own, -1, wokenAt(1), { clock: idle }), true);
  const stoppedReader = new DatabaseSync(own.wakes, { readOnly: true });
  try {
    stoppedReader.exec('BEGIN');
    stoppedReader.prepare('SELECT version FROM wake_record').get();
    assert.equal(await commitWakeRecord(own, 0, wokenAt(2), { clock: idle }), true);
  } finally {
    stoppedReader.close();
  }
  assert.equal(lastWakeOf((await readWakeRecord(own, { clock: idle })).record), 2);
});

/** A connection of another of the member's processes holding the record's write lock until it lets go. */
function writeLockHeld(file) {
  const holder = new DatabaseSync(file);
  holder.exec('BEGIN IMMEDIATE');
  return { release: () => { holder.exec('ROLLBACK'); holder.close(); } };
}

test("a commit waits for another of the member's processes that holds the record for a moment, and then goes through", async () => {
  const own = await newOwnFolders();
  assert.equal(await commitWakeRecord(own, -1, wokenAt(1), { clock: idle }), true);
  const held = writeLockHeld(own.wakes);
  setTimeout(held.release, 300);
  assert.equal(await commitWakeRecord(own, 0, wokenAt(2), { clock: idle }), true);
  assert.equal(lastWakeOf((await readWakeRecord(own, { clock: idle })).record), 2);
});

test("a commit waits however long another of the member's processes holds the record, on the clock, and goes through once it lets go", async () => {
  const own = await newOwnFolders();
  assert.equal(await commitWakeRecord(own, -1, wokenAt(1), { clock: idle }), true);
  const held = writeLockHeld(own.wakes);
  const clock = boundedClock();
  const release = clock.now() + ONE_MINUTE;
  let released = false;
  const watching = { ...clock, sleep: async (ms, options) => { await clock.sleep(ms, options); if (!released && clock.now() >= release) { released = true; held.release(); } } };
  try {
    assert.equal(await commitWakeRecord(own, 0, wokenAt(2), { clock: watching }), true);
  } finally {
    if (!released) held.release();
  }
  assert.ok(clock.now() >= release);
  assert.equal(lastWakeOf((await readWakeRecord(own, { clock: idle })).record), 2);
});

test("a commit's wait for another of the member's processes ends with the abort of its signal, committing nothing", async () => {
  const own = await newOwnFolders();
  assert.equal(await commitWakeRecord(own, -1, wokenAt(1), { clock: idle }), true);
  const held = writeLockHeld(own.wakes);
  let released = false;
  const letGo = () => { if (!released) { released = true; held.release(); } };
  const stop = new AbortController();
  const clock = virtualClock();
  let sleeps = 0;
  const watching = { ...clock, sleep: async (ms, options) => { await clock.sleep(ms, options); sleeps += 1; if (sleeps === 50) stop.abort(); if (sleeps === 200) letGo(); } };
  try {
    await assert.rejects(commitWakeRecord(own, 0, wokenAt(2), { clock: watching, signal: stop.signal }), (error) => error.name === 'AbortError');
  } finally {
    letGo();
  }
  assert.equal(lastWakeOf((await readWakeRecord(own, { clock: idle })).record), 1);
});

test('a record whose folder was removed and made again is read and written at its path, not through the file it replaced', async () => {
  const own = await newOwnFolders();
  assert.equal(await commitWakeRecord(own, -1, wokenAt(1), { clock: idle }), true);
  await rm(path.dirname(own.wakes), { recursive: true });
  await mkdir(path.dirname(own.wakes));
  const replacing = new DatabaseSync(own.wakes);
  replacing.exec('CREATE TABLE wake_record (only INTEGER PRIMARY KEY CHECK (only = 1), version INTEGER NOT NULL, record TEXT NOT NULL)');
  replacing.prepare('INSERT INTO wake_record VALUES (1, 0, ?)').run(serialiseWakeRecord(wokenAt(7)));
  replacing.close();
  assert.deepEqual(await readWakeRecord(own, { clock: idle }).then(({ record, version }) => [lastWakeOf(record), version]), [7, 0]);
  assert.equal(await commitWakeRecord(own, 0, wokenAt(8), { clock: idle }), true);
  const reading = new DatabaseSync(own.wakes);
  assert.equal(Number(reading.prepare('SELECT version FROM wake_record').get().version), 1);
  reading.close();
});
