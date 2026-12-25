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
const message = (id, place, at, replyTo = null) => ({ kind: 'post', id, place, thread: M1, sender: 'run/builder', recipient: 'run/critic', replyTo, verifiedBy: 'grants-alone', at, text: `text of ${id}`, recordedBy: null, project: null, effort: null, fields: null, attachments: null, filedBy: null });
const first = message(M1, 1, '2026-11-27T10:00:00.000Z');
const reply = message(M2, 2, '2026-11-27T10:01:00.000Z', M1);
/** The query README gives for reading a thread back in order. */
const THREAD_IN_ORDER = 'SELECT * FROM messages WHERE thread = ? ORDER BY place';
const fact = (id, about, kind, at, known) => ({ id, message: about, kind, by: 'run/critic', at, number: null, state: null, since: null, successor: null, thread: null, project: null, effort: null, ...known });
const delivered = fact(`${M1}.delivered`, M1, 'delivered', '2026-11-27T10:00:00.000Z', { by: 'run/builder' });
const undeliverable = fact(`${M2}.undeliverable`, M2, 'undeliverable', '2026-11-27T10:06:00.000Z', { state: 'deaf', since: '2026-11-27T10:01:00.000Z' });
const returned = fact(`${M2}.returned`, M2, 'returned', '2026-11-27T10:06:30.000Z', { successor: 'run/builder' });
const [F1, F2] = ['01JDQ0000000000000000000F1', '01JDQ0000000000000000000F2'];
/** The second message of a thread moved to a thread of its own, and then back. */
const movedOut = fact(F1, M2, 'filed', '2026-11-27T10:07:00.000Z', { number: 1, thread: M2 });
const movedBack = fact(F2, M2, 'filed', '2026-11-27T10:08:00.000Z', { number: 2, thread: M1 });

test('rows applied with a position read back, an undeliverable fact with its state and since, and the position with them', async () => {
  const file = await newViewFile();
  const view = await openView(file, { clock: idle });
  assert.equal(view.position(), undefined);
  await view.apply({ messages: [first, reply], facts: [delivered, undeliverable] }, '{"a":2}');
  view.close();
  const reader = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(reader.prepare('SELECT id, place, thread, sender, recipient, reply_to, verified_by, at, text FROM messages ORDER BY id').all().map((row) => ({ ...row })), [
    { id: M1, place: 1, thread: M1, sender: 'run/builder', recipient: 'run/critic', reply_to: null, verified_by: 'grants-alone', at: first.at, text: first.text },
    { id: M2, place: 2, thread: M1, sender: 'run/builder', recipient: 'run/critic', reply_to: M1, verified_by: 'grants-alone', at: reply.at, text: reply.text },
  ]);
  assert.deepEqual(reader.prepare('SELECT message, kind, member, at, state, since FROM facts ORDER BY message').all().map((row) => ({ ...row })), [
    { message: M1, kind: 'delivered', member: 'run/builder', at: delivered.at, state: null, since: null },
    { message: M2, kind: 'undeliverable', member: 'run/critic', at: undeliverable.at, state: 'deaf', since: undeliverable.since },
  ]);
  reader.close();
  assert.equal((await openView(file, { clock: idle })).position(), '{"a":2}');
});

test("A59 the view holds a returned fact's successor, and queues its span with it", async () => {
  const file = await newViewFile();
  const view = await openView(file, { clock: idle });
  await view.apply({ messages: [reply], facts: [returned] }, '{}');
  assert.deepEqual(view.unsent(10), [reply, { ...returned, trace: M1 }]);
  view.close();
  assert.deepEqual(viewTablesIfReadable(file).facts.map(({ kind, successor }) => [kind, successor]), [['returned', 'run/builder']]);
});

test("a thread reads back by README's query in the board's order, its question first where its answer's time is the earlier", async () => {
  const file = await newViewFile();
  const view = await openView(file, { clock: idle });
  const answeredBeforeAsked = message(M2, 2, '2026-11-27T09:59:00.000Z', M1);
  await view.apply({ messages: [answeredBeforeAsked, first], facts: [] }, '{}');
  view.close();
  const reader = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(reader.prepare(THREAD_IN_ORDER).all(M1).map(({ id }) => id), [M1, M2]);
  reader.close();
});

test('the view puts a moved post in its current thread, whichever of the move and the post it is given first, and says where it was posted', async () => {
  const file = await newViewFile();
  const view = await openView(file, { clock: idle });
  const placedIn = () => {
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      return reader.prepare('SELECT id, thread, posted_in FROM messages ORDER BY place').all().map((row) => Object.values(row));
    } finally {
      reader.close();
    }
  };
  await view.apply({ messages: [first], facts: [movedOut] }, '{}');
  await view.apply({ messages: [reply], facts: [] }, '{}');
  assert.deepEqual(placedIn(), [[M1, M1, M1], [M2, M2, M1]]);
  await view.apply({ messages: [], facts: [movedBack] }, '{}');
  assert.deepEqual(placedIn(), [[M1, M1, M1], [M2, M1, M1]]);
  view.close();
});

test("the view keeps two facts of one kind about one post, and queues each one's span on the trace of the thread the post was posted in", async () => {
  const file = await newViewFile();
  const view = await openView(file, { clock: idle });
  assert.equal(await view.apply({ messages: [reply], facts: [movedOut, movedBack] }, '{}'), 3);
  assert.equal(await view.apply({ messages: [], facts: [movedOut, movedBack] }, '{}'), 0);
  assert.deepEqual(view.unsent(10), [reply, { ...movedOut, trace: M1 }, { ...movedBack, trace: M1 }]);
  view.close();
  const reader = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(reader.prepare('SELECT id, number, kind, thread FROM facts ORDER BY number').all().map((row) => Object.values(row)), [[F1, 1, 'filed', M2], [F2, 2, 'filed', M1]]);
  reader.close();
});

test('a row applied again changes nothing, and counts as nothing new', async () => {
  const view = await openView(await newViewFile(), { clock: idle });
  assert.equal(await view.apply({ messages: [first], facts: [delivered] }, '{}'), 2);
  assert.equal(await view.apply({ messages: [{ ...first, text: 'another text' }], facts: [delivered] }, '{}'), 0);
  assert.deepEqual(view.newestOfEachSender(), [M1]);
  view.close();
});

test("each sender's newest message in the board's order, newest first, and with no message the newest fact's message", async () => {
  const view = await openView(await newViewFile(), { clock: idle });
  assert.deepEqual(view.newestOfEachSender(), []);
  await view.apply({ messages: [], facts: [delivered] }, '{}');
  assert.deepEqual(view.newestOfEachSender(), [M1]);
  const M3 = '01JDQ0000000000000000000M3';
  const fromCritic = { ...message(M3, 3, '2026-11-27T10:00:30.000Z'), sender: 'run/critic', recipient: 'run/builder' };
  await view.apply({ messages: [reply, first, fromCritic], facts: [] }, '{}');
  assert.deepEqual(view.newestOfEachSender(), [M3, M2]);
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

test("a view queues a fact's span once its message is in the view, with its message's thread, so a fact whose message it never holds queues nothing", async () => {
  const file = await newViewFile();
  const view = await openView(file, { clock: idle });
  const queued = () => {
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      return reader.prepare('SELECT span FROM unsent_spans ORDER BY seq').all().map(({ span }) => span);
    } finally {
      reader.close();
    }
  };
  await view.apply({ messages: [first], facts: [undeliverable] }, '{}');
  assert.deepEqual(queued(), [M1]);
  await view.apply({ messages: [reply], facts: [delivered, undeliverable] }, '{}');
  assert.deepEqual(view.unsent(10), [first, reply, { ...undeliverable, trace: M1 }, { ...delivered, trace: M1 }]);
  await view.sent([M1, undeliverable.id]);
  assert.deepEqual(view.unsent(10).map(({ id }) => id), [M2, delivered.id]);
  view.close();
});

test("a message and its fact given in the same pass queue the message's span, then the fact's, each once", async () => {
  const view = await openView(await newViewFile(), { clock: idle });
  await view.apply({ messages: [reply], facts: [undeliverable] }, '{}');
  assert.deepEqual(view.unsent(10), [reply, { ...undeliverable, trace: M1 }]);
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

/**
 * What a view of form 4 stores, written by hand: its form, and each table, view and index as SQLite
 * keeps its statement, spaces folded. A view that stores anything else is of another form.
 */
const FORM_4 = {
  form: 4,
  statements: [
    'CREATE TABLE facts (id TEXT PRIMARY KEY, message TEXT NOT NULL, kind TEXT NOT NULL, number INTEGER, member TEXT NOT NULL, at TEXT NOT NULL, state TEXT, since TEXT, successor TEXT, thread TEXT, project TEXT, effort TEXT)',
    'CREATE INDEX facts_by_message ON facts (message, kind, number)',
    "CREATE VIEW messages AS SELECT id, place, coalesce((SELECT facts.thread FROM facts WHERE facts.message = posts.id AND facts.kind = 'filed' ORDER BY facts.number DESC LIMIT 1), posts.posted_in) AS thread, posted_in, sender, recipient, reply_to, verified_by, recorded_by, project, effort, fields, attachments, filed_by, at, text FROM posts",
    'CREATE TABLE position (only INTEGER PRIMARY KEY CHECK (only = 1), position TEXT NOT NULL)',
    'CREATE TABLE posts (id TEXT PRIMARY KEY, place INTEGER NOT NULL, posted_in TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, reply_to TEXT, verified_by TEXT NOT NULL, recorded_by TEXT, project TEXT, effort TEXT, fields TEXT, attachments TEXT, filed_by TEXT, at TEXT NOT NULL, text TEXT NOT NULL)',
    'CREATE TABLE unsent_spans (seq INTEGER PRIMARY KEY, span TEXT NOT NULL UNIQUE, message TEXT NOT NULL, kind TEXT NOT NULL)',
  ],
};

test('a view made now is of form 4, storing what form 4 stores', async () => {
  const file = await newViewFile();
  (await openView(file, { clock: idle })).close();
  const reader = new DatabaseSync(file, { readOnly: true });
  const made = {
    form: reader.prepare('PRAGMA user_version').get().user_version,
    statements: reader.prepare('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(({ sql }) => sql.replace(/\s+/g, ' ')),
  };
  reader.close();
  assert.deepEqual(made, FORM_4, "the view's form and its statements disagree with the form written here: where what the view stores changed, give VIEW_FORM in src/recorder/view.mjs a new value, so a view of the earlier form is refused; then write that form and its statements here");
});

/** The facts table of a view of form 3, whose facts carry no successor, written by hand. */
const FORM_3_FACTS = 'CREATE TABLE facts (id TEXT PRIMARY KEY, message TEXT NOT NULL, kind TEXT NOT NULL, number INTEGER, member TEXT NOT NULL, at TEXT NOT NULL, state TEXT, since TEXT, thread TEXT, project TEXT, effort TEXT)';

test('A60 a view of form 3, whose facts carry no successor, is refused bad-view, saying to remove it so the recorder makes it again, and left as it is', async () => {
  const earlier = await newViewFile();
  const database = new DatabaseSync(earlier);
  database.exec(`PRAGMA application_id = ${0x426f7264}; PRAGMA user_version = 3; ${FORM_3_FACTS};`);
  database.close();
  await assert.rejects(openView(earlier, { clock: idle }), (error) => refusedAs('bad-view')(error) && /another form \(3\)/.test(error.message) && /remove it/.test(error.message) && /makes it again from the board/.test(error.message));
  const reader = new DatabaseSync(earlier, { readOnly: true });
  assert.deepEqual([reader.prepare('PRAGMA user_version').get().user_version, reader.prepare('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL').all().map(({ sql }) => sql)], [3, [FORM_3_FACTS]]);
  reader.close();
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
