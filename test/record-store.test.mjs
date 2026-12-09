import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, readdir } from 'node:fs/promises';
import path from 'node:path';
import { openRecordForReading, openRecordForWriting, RecordUnavailable } from '../src/local/record-store.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { scratchFolders } from './scratch.mjs';
import { boundedClock, systemTiming, virtualClock, workBeside } from './clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const [P1, P2, P3] = ['01JDQ0000000000000000000P1', '01JDQ0000000000000000000P2', '01JDQ0000000000000000000P3'].map((text) => BoardId.parse(text));
const at = (minute) => `2026-11-27T10:0${minute}:00.000Z`;
const post = (id, text, minute, replyTo, from = builder, to = critic) => newPost({ id, from, to, text, verifiedBy: 'grants-alone', at: at(minute), replyTo, threadOf: () => P1 });
const fact = (kind, about, minute, by = builder) => newFact({ fact: kind, about, by, at: at(minute) });
const recorded = (...records) => ({ outcome: 'recorded', records });
const newScratch = scratchFolders('board-record-');
const newRecordFile = async () => path.join(await newScratch(), 'record.sqlite');

test('a recorded decision reads back by key: the post, its facts, and the posts a member sent in order', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'question', 0), fact('delivered', P1, 0)));
  await record.decide(() => recorded(post(P2, 'answer', 2, P1, critic, builder), fact('delivered', P2, 2, critic), fact('answered', P1, 2, critic)));
  await record.decide(() => recorded(fact('read', P1, 3, critic)));
  await record.decide(() => recorded(post(P3, 'more', 4), fact('delivered', P3, 4)));
  const view = record.view(P1);
  assert.deepEqual([view.post.text, view.facts], ['question', { delivered: at(0), answered: at(2), read: at(3) }]);
  assert.deepEqual(record.postsFrom(builder).map(({ text }) => text), ['question', 'more']);
  assert.deepEqual(record.view(BoardId.parse('01JDQ00000000000000000000X')), { post: undefined, facts: {} });
  record.close();
});

test('a record recorded twice keeps its first form', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'first', 0), fact('delivered', P1, 0)));
  await record.decide(() => recorded(post(P1, 'second', 5), fact('delivered', P1, 5)));
  assert.deepEqual([record.view(P1).post.text, record.view(P1).facts], ['first', { delivered: at(0) }]);
  assert.deepEqual(record.postsFrom(builder).map(({ text }) => text), ['first']);
  record.close();
});

test("a refusal reads back by its request's owner and name, and answers no other request", async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => ({ outcome: 'refused', owner: builder, name: 'a.json', refusal: new BoardRefusal('not-granted', 'run/builder may not post to run/lead') }));
  const refusal = record.refusal(builder, 'a.json');
  assert.ok(refusal instanceof BoardRefusal);
  assert.deepEqual([refusal.code, refusal.message], ['not-granted', 'run/builder may not post to run/lead']);
  assert.equal(record.refusal(builder, 'b.json'), undefined);
  assert.equal(record.refusal(critic, 'a.json'), undefined);
  record.close();
});

test('a decision that fails records nothing of it', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await assert.rejects(record.decide(() => {
    throw new Error('the decision failed');
  }), /the decision failed/);
  await assert.rejects(record.decide(() => recorded(post(P1, 'half', 0), { kind: 'fact', id: 'not a fact' })));
  assert.deepEqual(record.view(P1), { post: undefined, facts: {} });
  record.close();
});

test("a member's unacknowledged posts are those to it, in the order recorded, until a decision records their acknowledgement", async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  for (const [id, text, minute] of [[P1, 'one', 0], [P2, 'two', 1], [P3, 'three', 2]]) await record.decide(() => recorded(post(id, text, minute), fact('delivered', id, minute)));
  assert.deepEqual([...record.unacknowledgedTo(critic)].map(({ text }) => text), ['one', 'two', 'three']);
  assert.deepEqual([...record.unacknowledgedTo(builder)], []);
  await record.decide(() => ({ outcome: 'acknowledged', id: P2 }));
  assert.deepEqual([...record.unacknowledgedTo(critic)].map(({ text }) => text), ['one', 'three']);
  record.close();
});

test("a post's sender, recipient and acknowledgement read back without its text", async () => {
  const file = await newRecordFile();
  const record = openRecordForWriting(file, { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'one', 0), fact('delivered', P1, 0)));
  await record.decide(() => recorded(post(P2, 'two', 1), fact('delivered', P2, 1)));
  await record.decide(() => ({ outcome: 'acknowledged', id: P2 }));
  const { DatabaseSync } = await loadSqlite();
  const editor = new DatabaseSync(file);
  editor.exec("UPDATE posts SET record = 'not a record'");
  editor.close();
  const addressed = (id) => {
    const found = record.addressed(id);
    return found === undefined ? undefined : [found.from.toString(), found.to.toString(), found.acknowledged];
  };
  assert.deepEqual([addressed(P1), addressed(P2), addressed(P3)], [['run/builder', 'run/critic', false], ['run/builder', 'run/critic', true], undefined]);
  record.close();
});

test('a board with no record yet is read as holding nothing, and reading it creates nothing', async () => {
  const file = await newRecordFile();
  assert.equal(openRecordForReading(file), undefined);
  assert.deepEqual(await readdir(path.dirname(file)), []);
});

test('a reader reads the record from a folder and a file it cannot write', async () => {
  const file = await newRecordFile();
  const writer = openRecordForWriting(file, { clock: systemTiming.clock });
  await writer.decide(() => recorded(post(P1, 'question', 0), fact('delivered', P1, 0)));
  writer.close();
  await chmod(file, 0o444);
  await chmod(path.dirname(file), 0o555);
  try {
    const reader = openRecordForReading(file);
    assert.deepEqual(reader.view(P1).facts, { delivered: at(0) });
    reader.close();
  } finally {
    await chmod(path.dirname(file), 0o755);
  }
});

const ONE_MINUTE = 60_000;

/** A virtual clock that calls `after` once each time it has slept. */
function clockWatching(after) {
  const clock = boundedClock();
  return { ...clock, sleep: async (ms, options) => { await clock.sleep(ms, options); after(clock); } };
}

test('a decision waits for a record another connection holds however long, letting other work run, and is recorded once it is let go', async () => {
  const file = await newRecordFile();
  const { DatabaseSync } = await loadSqlite();
  const holder = new DatabaseSync(file);
  const start = msOfTime('2026-12-08T10:00:00.000Z');
  const clock = clockWatching((moved) => { if (moved.now() >= start + ONE_MINUTE && holder.isTransaction) holder.exec('COMMIT'); });
  const record = openRecordForWriting(file, { clock });
  holder.exec('BEGIN EXCLUSIVE');
  const otherWork = workBeside();
  let turns;
  try {
    await record.decide(() => recorded(post(P1, 'let go', 0), fact('delivered', P1, 0)));
  } finally {
    turns = otherWork.stop();
    if (holder.isTransaction) holder.exec('ROLLBACK');
    holder.close();
  }
  assert.ok(turns > 0, 'nothing else ran while the decision waited');
  assert.ok(clock.now() >= start + ONE_MINUTE);
  assert.equal(record.view(P1).post.text, 'let go');
  record.close();
});

test("a pass's decisions are recorded together: where one of them fails, none of them is", async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await assert.rejects(record.decideAll([() => recorded(post(P1, 'one', 0), fact('delivered', P1, 0)), () => recorded(post(P2, 'two', 1), fact('delivered', P2, 1)), () => {
    throw new Error('the pass fails here');
  }]), /the pass fails here/);
  assert.deepEqual(record.postsFrom(builder), []);
  const decided = await record.decideAll([() => recorded(post(P1, 'one', 0), fact('delivered', P1, 0)), (held) => (held.post(P1) === undefined ? { outcome: 'settled' } : recorded(post(P2, 'two', 1), fact('delivered', P2, 1)))]);
  assert.deepEqual(decided.map(({ outcome }) => outcome), ['recorded', 'recorded']);
  assert.deepEqual(record.postsFrom(builder).map(({ text }) => text), ['one', 'two']);
  record.close();
});

test('a decision waiting for a record another connection holds ends, recording nothing, once its forwarder is asked to stop', async () => {
  const file = await newRecordFile();
  const stop = new AbortController();
  let sleeps = 0;
  const clock = clockWatching(() => { sleeps += 1; if (sleeps === 100) stop.abort(); });
  const record = openRecordForWriting(file, { clock, signal: stop.signal });
  const { DatabaseSync } = await loadSqlite();
  const holder = new DatabaseSync(file);
  holder.exec('BEGIN EXCLUSIVE');
  try {
    await assert.rejects(record.decide(() => recorded(post(P1, 'never', 0), fact('delivered', P1, 0))), (error) => error.name === 'AbortError');
  } finally {
    holder.exec('ROLLBACK');
    holder.close();
  }
  assert.equal(record.view(P1).post, undefined);
  assert.equal(record.postsFrom(builder).length, 0);
  record.close();
});

test('a decision whose commit finds a reader still reading waits for it, and is recorded once the reader finishes', async () => {
  const file = await newRecordFile();
  const record = openRecordForWriting(file, { clock: systemTiming.clock });
  const { DatabaseSync } = await loadSqlite();
  const reader = new DatabaseSync(file);
  reader.exec('BEGIN');
  reader.prepare('SELECT count(*) FROM posts').get();
  setImmediate(() => reader.exec('COMMIT'));
  try {
    await record.decide(() => recorded(post(P1, 'after the reader', 0), fact('delivered', P1, 0)));
  } finally {
    if (reader.isTransaction) reader.exec('ROLLBACK');
    reader.close();
  }
  assert.equal(record.view(P1).post.text, 'after the reader');
  record.close();
});

test("the records after a place in one source are read in the order recorded, a source being the posts or facts of a member's sent or received messages", async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'one', 0), fact('delivered', P1, 0)));
  await record.decide(() => recorded(post(P2, 'two', 1, P1, critic, builder), fact('delivered', P2, 1, critic), fact('answered', P1, 1, critic)));
  await record.decide(() => recorded(fact('read', P1, 2, critic)));
  await record.decide(() => recorded(post(P3, 'three', 3), fact('delivered', P3, 3)));
  const read = (source, seq, limit = 10) => record.recordsAfter(source, seq, limit).map(({ record: one }) => (one.kind === 'post' ? one.text : `${one.fact} ${one.about.toString().slice(-2)}`));
  assert.deepEqual(read({ records: 'posts', of: 'sender', member: builder }, 0), ['one', 'three']);
  assert.deepEqual(read({ records: 'posts', of: 'recipient', member: builder }, 0), ['two']);
  assert.deepEqual(read({ records: 'facts', of: 'sender', member: builder }, 0), ['delivered P1', 'answered P1', 'read P1', 'delivered P3']);
  assert.deepEqual(read({ records: 'facts', of: 'recipient', member: builder }, 0), ['delivered P2']);
  const [first] = record.recordsAfter({ records: 'posts', of: 'sender', member: builder }, 0, 1);
  assert.deepEqual([read({ records: 'posts', of: 'sender', member: builder }, 0, 1), read({ records: 'posts', of: 'sender', member: builder }, first.seq)], [['one'], ['three']]);
  record.close();
});

test('a record another connection holds is known to be held by a look that reads nothing else, and is not once it is let go', async () => {
  const file = await newRecordFile();
  const record = openRecordForWriting(file, { clock: virtualClock() });
  const { DatabaseSync } = await loadSqlite();
  const holder = new DatabaseSync(file);
  holder.exec('BEGIN EXCLUSIVE');
  assert.throws(() => record.available(), RecordUnavailable);
  holder.exec('ROLLBACK');
  holder.close();
  assert.doesNotThrow(() => record.available());
  record.close();
});

/** Starts a decision in a process of its own that records more than the page cache holds, so the rollback journal is hot, and kills it before the commit. */
function killedMidDecision(file) {
  const href = (path) => new URL(path, import.meta.url).href;
  const script = `
    const { openRecordForWriting } = await import(${JSON.stringify(href('../src/local/record-store.mjs'))});
    const { newPost } = await import(${JSON.stringify(href('../src/records.mjs'))});
    const { BoardId } = await import(${JSON.stringify(href('../src/ids.mjs'))});
    const { MemberId } = await import(${JSON.stringify(href('../src/member-id.mjs'))});
    const { systemClock } = await import(${JSON.stringify(href('../src/system-clock.mjs'))});
    const [from, to, at] = [MemberId.parse('run/builder'), MemberId.parse('run/critic'), '2026-12-08T10:00:00.000Z'];
    function* records() {
      for (let index = 0; index < 8; index += 1) yield newPost({ id: BoardId.fresh(systemClock), from, to, text: 'x'.repeat(1024 * 1024), verifiedBy: 'grants-alone', at, threadOf: () => undefined });
      process.kill(process.pid, 'SIGKILL');
    }
    await openRecordForWriting(${JSON.stringify(file)}, { clock: systemClock }).decide(() => ({ outcome: 'recorded', records: records() }));
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
}

test('a writer that meets the hot journal a killed writer left rolls it back and decides, without waiting', async () => {
  const file = await newRecordFile();
  openRecordForWriting(file, { clock: virtualClock() }).close();
  assert.equal(killedMidDecision(file).signal, 'SIGKILL');
  const clock = virtualClock();
  const bounded = { ...clock, sleep: async (ms, options) => { if (clock.slept.length > 20) throw new Error('the writer waited for a journal it could roll back'); await clock.sleep(ms, options); } };
  const record = openRecordForWriting(file, { clock: bounded });
  await record.decide(() => recorded(post(P1, 'after the crash', 0), fact('delivered', P1, 0)));
  assert.equal(record.view(P1).post.text, 'after the crash');
  assert.deepEqual(clock.slept, []);
  record.close();
});
