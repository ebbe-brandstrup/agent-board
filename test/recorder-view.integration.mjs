import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { openView } from '../src/recorder/view.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { viewTablesIfReadable } from './support/places/recorder.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';

const { DatabaseSync } = await loadSqlite();
const newScratch = scratchFolders('board-view-');
const newViewFile = async () => path.join(await newScratch(), 'board.sqlite');
/** The clock of the cases that meet no other connection holding the view, so never wait on it. */
const idle = virtualClock();
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

const [M1, M2] = ['01JDQ0000000000000000000M1', '01JDQ0000000000000000000M2'];
const message = (id, at, replyTo = null) => ({ id, thread: M1, sender: 'run/builder', recipient: 'run/critic', replyTo, verifiedBy: 'grants-alone', at, text: `text of ${id}` });
const first = message(M1, '2026-11-27T10:00:00.000Z');
const reply = message(M2, '2026-11-27T10:01:00.000Z', M1);
const delivered = { message: M1, kind: 'delivered', by: 'run/builder', at: '2026-11-27T10:00:00.000Z' };

test('rows applied with a position read back, and the position with them', async () => {
  const file = await newViewFile();
  const view = await openView(file, { clock: idle });
  assert.equal(view.position(), undefined);
  await view.apply({ messages: [first, reply], facts: [delivered] }, '{"a":2}');
  view.close();
  const reader = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(reader.prepare('SELECT id, thread, sender, recipient, reply_to, verified_by, at, text FROM messages ORDER BY at').all().map((row) => ({ ...row })), [
    { id: M1, thread: M1, sender: 'run/builder', recipient: 'run/critic', reply_to: null, verified_by: 'grants-alone', at: first.at, text: first.text },
    { id: M2, thread: M1, sender: 'run/builder', recipient: 'run/critic', reply_to: M1, verified_by: 'grants-alone', at: reply.at, text: reply.text },
  ]);
  assert.deepEqual(reader.prepare('SELECT message, kind, member, at FROM facts').all().map((row) => ({ ...row })), [{ message: M1, kind: 'delivered', member: 'run/builder', at: delivered.at }]);
  reader.close();
  assert.equal((await openView(file, { clock: idle })).position(), '{"a":2}');
});

test('a row applied again changes nothing, and counts as nothing new', async () => {
  const view = await openView(await newViewFile(), { clock: idle });
  assert.equal(await view.apply({ messages: [first], facts: [delivered] }, '{}'), 2);
  assert.equal(await view.apply({ messages: [{ ...first, text: 'another text' }], facts: [delivered] }, '{}'), 0);
  assert.deepEqual(view.newestOfEachSender(), [M1]);
  view.close();
});

test("each sender's newest message, newest first, and with no message the newest fact's message", async () => {
  const view = await openView(await newViewFile(), { clock: idle });
  assert.deepEqual(view.newestOfEachSender(), []);
  await view.apply({ messages: [], facts: [delivered] }, '{}');
  assert.deepEqual(view.newestOfEachSender(), [M1]);
  const M3 = '01JDQ0000000000000000000M3';
  const fromCritic = { ...message(M3, '2026-11-27T10:00:30.000Z'), sender: 'run/critic', recipient: 'run/builder' };
  await view.apply({ messages: [reply, first, fromCritic], facts: [] }, '{}');
  assert.deepEqual(view.newestOfEachSender(), [M2, M3]);
  view.close();
});

test('a view queues each new message for its span until it is sent', async () => {
  const view = await openView(await newViewFile(), { clock: idle });
  await view.apply({ messages: [first, reply], facts: [] }, '{}');
  await view.apply({ messages: [first], facts: [] }, '{}');
  assert.deepEqual(view.unsent(10).map(({ id }) => id), [M1, M2]);
  assert.deepEqual(view.unsent(1).map(({ id }) => id), [M1]);
  await view.sent([M1]);
  assert.deepEqual(view.unsent(10), [reply]);
  view.close();
});

test('a message given again after its span was sent is not queued again', async () => {
  const view = await openView(await newViewFile(), { clock: idle });
  await view.apply({ messages: [first], facts: [] }, '{}');
  await view.sent([M1]);
  await view.apply({ messages: [first], facts: [] }, '{}');
  assert.deepEqual(view.unsent(10), []);
  view.close();
});

test('a file that is not a view is refused as bad-view, and left as it was', async () => {
  const other = await newViewFile();
  const database = new DatabaseSync(other);
  database.exec('CREATE TABLE notes (text TEXT)');
  database.close();
  await assert.rejects(openView(other, { clock: idle }), refusedAs('bad-view'));
  const reader = new DatabaseSync(other, { readOnly: true });
  assert.deepEqual(reader.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name), ['notes']);
  reader.close();
  const text = await newViewFile();
  await writeFile(text, 'not a database at all, but long enough to be read as one by sqlite\n'.repeat(20));
  await assert.rejects(openView(text, { clock: idle }), refusedAs('bad-view'));
});

test('a write to the view waits however long another connection holds it, on the clock, and goes through once it lets go', async () => {
  const file = await newViewFile();
  const clock = boundedClock();
  const view = await openView(file, { clock });
  const holder = new DatabaseSync(file);
  holder.exec('BEGIN IMMEDIATE');
  const release = clock.now() + 60_000;
  const watching = { ...clock, sleep: async (ms, options) => { await clock.sleep(ms, options); if (clock.now() >= release && holder.isTransaction) holder.exec('ROLLBACK'); } };
  const waiting = await openView(file, { clock: watching });
  try {
    assert.equal(await waiting.apply({ messages: [first], facts: [] }, '{}'), 1);
  } finally {
    if (holder.isTransaction) holder.exec('ROLLBACK');
    holder.close();
  }
  assert.ok(clock.now() >= release);
  assert.deepEqual(view.newestOfEachSender(), [M1]);
  view.close();
  waiting.close();
});

test('a view cannot be read yet where it has no file, a file without its tables, or a file locked while its tables are made; a built view is read by its tables; and a file that is no database is refused', async () => {
  const file = await newViewFile();
  assert.equal(viewTablesIfReadable(file), undefined, 'no file yet');
  new DatabaseSync(file).close();
  assert.equal(viewTablesIfReadable(file), undefined, 'a file with no tables yet');
  const making = new DatabaseSync(file);
  try {
    making.exec('BEGIN EXCLUSIVE');
    assert.equal(viewTablesIfReadable(file), undefined, 'a file locked while its tables are made');
  } finally {
    making.exec('ROLLBACK');
    making.close();
  }
  (await openView(file, { clock: idle })).close();
  assert.deepEqual(viewTablesIfReadable(file), { messages: [], facts: [] });
  const notADatabase = await newViewFile();
  await writeFile(notADatabase, 'not a database, though long enough to have a header to read');
  assert.throws(() => viewTablesIfReadable(notADatabase), { errcode: 26 });
});
