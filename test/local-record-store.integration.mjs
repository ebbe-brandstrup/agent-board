import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { makeRecordWhereThereIsNone, openRecordForWriting } from '../src/local/record-store.mjs';
import { NotRecorded } from '../src/local/record-writes.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal, isOfOneMessage, ofOneMessage } from '../src/refusal.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { boundedClock, systemTiming, virtualClock } from './support/values/clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const [P1, P2, P3] = ['01JDQ0000000000000000000P1', '01JDQ0000000000000000000P2', '01JDQ0000000000000000000P3'].map((text) => BoardId.parse(text));
const at = (minute) => `2026-11-27T10:0${minute}:00.000Z`;
const post = (id, text, minute, replyTo, from = builder, to = critic) => newPost({ id, from, to, text, verifiedBy: 'grants-alone', at: at(minute), replyTo, threadOf: () => P1 });
const fact = (kind, about, minute, by = builder) => newFact({ fact: kind, about, by, at: at(minute) });
const recorded = (...records) => ({ outcome: 'recorded', records });
const newScratch = scratchFolders('board-record-');
const newRecordFile = async () => path.join(await newScratch(), 'record.sqlite');

test('a recorded decision reads back by key: the post and its facts', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'question', 0), fact('delivered', P1, 0)));
  await record.decide(() => recorded(post(P2, 'answer', 2, P1, critic, builder), fact('delivered', P2, 2, critic), fact('answered', P1, 2, critic)));
  await record.decide(() => recorded(fact('read', P1, 3, critic)));
  await record.decide(() => recorded(post(P3, 'more', 4), fact('delivered', P3, 4)));
  assert.deepEqual([record.post(P1).text, record.facts(P1)], ['question', { delivered: at(0), answered: at(2), read: at(3) }]);
  const unknown = BoardId.parse('01JDQ00000000000000000000X');
  assert.deepEqual([record.post(unknown), record.facts(unknown)], [undefined, {}]);
  record.close();
});

test('posts and facts recorded in one commit take their places in one order, the order they were decided in', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decideAll([
    () => recorded(post(P1, 'question', 0), fact('delivered', P1, 0)),
    () => recorded(post(P2, 'more', 1), fact('delivered', P2, 1)),
    () => recorded(fact('read', P1, 0, critic)),
  ]);
  const { posts, facts } = record.publication(1);
  const inOrder = [...posts, ...facts].sort((one, other) => one.seq - other.seq);
  assert.deepEqual(inOrder.map(({ id, kind }) => `${id} ${kind}`), [`${P1} post`, `${P1} delivered`, `${P2} post`, `${P2} delivered`, `${P1} read`]);
  assert.equal(new Set(inOrder.map(({ seq }) => seq)).size, inOrder.length);
  record.close();
});

test('a decision whose record collides with one the record holds is not taken: nothing of the transaction is recorded, and the error says what was not taken', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'first', 0), fact('delivered', P1, 0)));
  await assert.rejects(record.decideAll([() => recorded(post(P2, 'beside it', 1)), () => recorded(post(P1, 'second', 5), fact('delivered', P1, 5))]), (error) => error instanceof NotRecorded && /post/.test(error.message));
  assert.deepEqual([record.post(P1).text, record.post(P2), record.commitNumber()], ['first', undefined, 1]);
  record.close();
});

/** A refusal of the request at `index`, as a forwarder writes in place of a decision the record does not take. */
const refusedInstead = (index) => ({ outcome: 'refused', owner: builder, name: `request-${index}.json`, refusal: new BoardRefusal('board-failed', 'not taken') });

test('a decision the record does not take whole is replaced by the one given instead, nothing of it written, and every decision beside it is recorded', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'first', 0), fact('delivered', P1, 0)));
  const notTaken = [];
  const decisions = await record.decideAll([
    () => recorded(post(P2, 'its own', 1), fact('delivered', P2, 1)),
    () => recorded(post(P3, 'colliding', 2), fact('delivered', P1, 2)),
    () => recorded(fact('read', BoardId.parse('01JDQ00000000000000000000X'), 3, critic)),
  ], { instead: (index, fault) => {
    notTaken.push([index, fault instanceof NotRecorded]);
    return refusedInstead(index);
  } });
  assert.deepEqual(decisions.map(({ outcome }) => outcome), ['recorded', 'refused', 'refused']);
  assert.deepEqual(notTaken, [[1, true], [2, true]]);
  assert.deepEqual([record.post(P2).text, record.post(P3), record.facts(P1), record.commitNumber()], ['its own', undefined, { delivered: at(0) }, 2]);
  assert.deepEqual(['request-1.json', 'request-2.json'].map((name) => record.refusal(builder, name)?.code), ['board-failed', 'board-failed']);
  record.close();
});

test('an acknowledgement of a post the record does not hold changes nothing, so it is not taken, and the decision given instead is written', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'first', 0), fact('delivered', P1, 0)));
  const notHeld = () => ({ outcome: 'acknowledged', id: P2 });
  await assert.rejects(record.decide(notHeld), (error) => error instanceof NotRecorded && /acknowledgement/.test(error.message));
  const [decision] = await record.decideAll([notHeld], { instead: refusedInstead });
  assert.deepEqual([decision.outcome, record.refusal(builder, 'request-0.json')?.code, record.commitNumber()], ['refused', 'board-failed', 2]);
  record.close();
});

test('a post after a row at the last place a board reads is not taken, as no place is left for it, and is not recorded at a place past it', async () => {
  const { DatabaseSync } = await loadSqlite();
  const file = await newRecordFile();
  const record = openRecordForWriting(file, { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'first', 0), fact('delivered', P1, 0)));
  const byHand = new DatabaseSync(file);
  byHand.exec(`UPDATE posts SET seq = ${2 ** 52 - 1} WHERE id = '${P1}'`);
  byHand.close();
  for (const id of [P2, P3]) {
    const [decision] = await record.decideAll([() => recorded(post(id, 'after it', 1), fact('delivered', id, 1))], { instead: () => refusedInstead(id) });
    assert.equal(decision.outcome, 'refused');
  }
  const seen = new DatabaseSync(file);
  assert.deepEqual(seen.prepare('SELECT id FROM posts').all().map(({ id }) => id), [P1.toString()]);
  seen.close();
  record.close();
});

test('a decision that records nothing makes no commit: one deferred or settled', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'first', 0), fact('delivered', P1, 0)));
  await record.decideAll([() => ({ outcome: 'deferred' }), () => ({ outcome: 'settled' })]);
  assert.equal(record.commitNumber(), 1);
  await record.decide(() => recorded(fact('read', P1, 3, critic)));
  assert.equal(record.commitNumber(), 2);
  record.close();
});

test("a record whose count of its commits is not its own, or that holds no count, records nothing more, and is refused in words that say what is damaged and what to do", async () => {
  const { DatabaseSync } = await loadSqlite();
  for (const count of ['-5', '0', '7', "'SECRET'", "X'00FF'", 'removed']) {
    const file = await newRecordFile();
    const record = openRecordForWriting(file, { clock: systemTiming.clock });
    await record.decide(() => recorded(post(P1, 'first', 0), fact('delivered', P1, 0)));
    const byHand = new DatabaseSync(file);
    byHand.exec(count === 'removed' ? 'DELETE FROM commits' : `UPDATE commits SET number = ${count}`);
    byHand.close();
    const isRefused = ({ code, message }) => code === 'bad-record' && /does not count its commits .* put back a copy/.test(message);
    await assert.rejects(record.decide(() => recorded(post(P2, 'second', 1), fact('delivered', P2, 1))), isRefused, count);
    assert.throws(() => record.commitNumber(), isRefused, count);
    assert.equal(record.post(P2), undefined, count);
    record.close();
  }
});

test('a refusal reads back, and is published, saying whether it is of the one message, as it was refused', async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  for (const [name, refusal] of [['a.json', ofOneMessage(new BoardRefusal('not-granted', 'sent to someone else'))], ['b.json', new BoardRefusal('not-granted', 'not a member the grants define')]]) {
    await record.decide(() => ({ outcome: 'refused', owner: builder, name, refusal }));
  }
  assert.deepEqual(['a.json', 'b.json'].map((name) => isOfOneMessage(record.refusal(builder, name))), [true, false]);
  assert.deepEqual([1, 2].map((commit) => record.publication(commit).refusals[0].ofOneMessage), [true, false]);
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
  assert.deepEqual([record.post(P1), record.facts(P1), record.commitNumber()], [undefined, {}, 0]);
  record.close();
});

test("each commit's publication holds the posts, facts and refusals that commit recorded, as the record holds their text", async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await record.decide(() => recorded(post(P1, 'one', 0), fact('delivered', P1, 0)));
  await record.decideAll([() => recorded(post(P2, 'two', 1, P1, critic, builder), fact('delivered', P2, 1, critic), fact('read', P1, 1, critic)), () => ({ outcome: 'refused', owner: critic, name: 'b.json', refusal: new BoardRefusal('not-granted', 'no') })]);
  const shown = (commit) => {
    const rows = record.publication(commit);
    return {
      commit: rows.commit,
      posts: rows.posts.map(({ id, sender, recipient, text }) => [id, `${sender}`, `${recipient}`, JSON.parse(text).text]),
      facts: rows.facts.map(({ id, kind, sender, recipient, text }) => [id, kind, `${sender}`, `${recipient}`, JSON.parse(text).fact]),
      refusals: rows.refusals.map(({ owner, request, code, why }) => [`${owner}`, request, code, why]),
    };
  };
  assert.deepEqual([shown(1), shown(2)], [
    { commit: 1, posts: [[P1.toString(), 'run/builder', 'run/critic', 'one']], facts: [[P1.toString(), 'delivered', 'run/builder', 'run/critic', 'delivered']], refusals: [] },
    { commit: 2, posts: [[P2.toString(), 'run/critic', 'run/builder', 'two']], facts: [[P2.toString(), 'delivered', 'run/critic', 'run/builder', 'delivered'], [P1.toString(), 'read', 'run/builder', 'run/critic', 'read']], refusals: [['run/critic', 'b.json', 'not-granted', 'no']] },
  ]);
  assert.ok(record.publication(2).posts[0].seq > record.publication(1).posts[0].seq);
  record.close();
});

test("a commit's publication holds the head, as of that commit, of each member the commit touched and of no other", async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  for (const [id, text, minute] of [[P1, 'one', 0], [P2, 'two', 1], [P3, 'three', 2]]) await record.decide(() => recorded(post(id, text, minute), fact('delivered', id, minute)));
  await record.decide(() => ({ outcome: 'acknowledged', id: P2 }));
  await record.decide(() => recorded(fact('read', P1, 3, critic)));
  await record.decide(() => recorded(fact('answered', P3, 4, critic)));
  await record.decide(() => ({ outcome: 'refused', owner: builder, name: 'a.json', refusal: new BoardRefusal('not-granted', 'no') }));
  const heads = (commit) => record.publication(commit).heads.map(({ member, unread, unacknowledged }) => [`${member}`, unread.map((id) => id.slice(-2)), unacknowledged.map((id) => id.slice(-2))]);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(heads), [
    [['run/critic', ['P1'], ['P1']]],
    [['run/critic', ['P1', 'P2'], ['P1', 'P2']]],
    [['run/critic', ['P1', 'P2', 'P3'], ['P1', 'P2', 'P3']]],
    [['run/critic', ['P1', 'P2', 'P3'], ['P1', 'P3']]],
    [['run/critic', ['P2', 'P3'], ['P1', 'P3']]],
    [],
    [],
  ]);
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

const ONE_MINUTE = 60_000;

/** A virtual clock that calls `after` once each time it has slept. */
function clockWatching(after) {
  const clock = boundedClock();
  return { ...clock, sleep: async (ms, options) => { await clock.sleep(ms, options); after(clock); } };
}

test('a decision waits on its clock for a record another connection holds however long, and is recorded once it is let go', async () => {
  const file = await newRecordFile();
  const { DatabaseSync } = await loadSqlite();
  const holder = new DatabaseSync(file);
  const start = msOfTime('2026-12-08T10:00:00.000Z');
  const clock = clockWatching((moved) => { if (moved.now() >= start + ONE_MINUTE && holder.isTransaction) holder.exec('COMMIT'); });
  const record = openRecordForWriting(file, { clock });
  holder.exec('BEGIN EXCLUSIVE');
  try {
    await record.decide(() => recorded(post(P1, 'let go', 0), fact('delivered', P1, 0)));
  } finally {
    if (holder.isTransaction) holder.exec('ROLLBACK');
    holder.close();
  }
  assert.ok(clock.now() >= start + ONE_MINUTE);
  assert.equal(record.post(P1).text, 'let go');
  record.close();
});

test("a pass's decisions are recorded together: where one of them fails, none of them is", async () => {
  const record = openRecordForWriting(await newRecordFile(), { clock: systemTiming.clock });
  await assert.rejects(record.decideAll([() => recorded(post(P1, 'one', 0), fact('delivered', P1, 0)), () => recorded(post(P2, 'two', 1), fact('delivered', P2, 1)), () => {
    throw new Error('the pass fails here');
  }]), /the pass fails here/);
  assert.deepEqual([record.post(P1), record.post(P2)], [undefined, undefined]);
  const decided = await record.decideAll([() => recorded(post(P1, 'one', 0), fact('delivered', P1, 0)), (held) => (held.post(P1) === undefined ? { outcome: 'settled' } : recorded(post(P2, 'two', 1), fact('delivered', P2, 1)))]);
  assert.deepEqual(decided.map(({ outcome }) => outcome), ['recorded', 'recorded']);
  assert.deepEqual([record.post(P1).text, record.post(P2).text], ['one', 'two']);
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
  assert.deepEqual([record.post(P1), record.commitNumber()], [undefined, 0]);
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
  assert.equal(record.post(P1).text, 'after the reader');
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
  assert.equal(record.post(P1).text, 'after the crash');
  assert.deepEqual(clock.slept, []);
  record.close();
});

test('work done while the record is held keeps every other connection from holding it until the work settles, whether it resolves or rejects', async () => {
  const file = await newRecordFile();
  const [record, another] = [0, 1].map(() => openRecordForWriting(file, { clock: virtualClock() }));
  const begun = [];
  const anothers = () => another.whileHeld(async () => begun.push('another'));
  await record.whileHeld(() => assert.rejects(anothers(), RecordUnavailable));
  await assert.rejects(record.whileHeld(async () => {
    await assert.rejects(anothers(), RecordUnavailable);
    throw new Error('the work fails here');
  }), /the work fails here/);
  assert.deepEqual(begun, []);
  await anothers();
  assert.deepEqual(begun, ['another']);
  record.close();
  another.close();
});

test("a record is made only once the work before it has settled, its file empty and no other forwarder making it until then", async () => {
  const file = await newRecordFile();
  const seen = {};
  await makeRecordWhereThereIsNone(file, async (record) => {
    seen.token = record.commitToken(0);
    seen.bytes = (await stat(file)).size;
    await assert.rejects(makeRecordWhereThereIsNone(file, async () => { seen.another = true; }), RecordUnavailable);
  });
  const record = openRecordForWriting(file, { clock: virtualClock() });
  assert.deepEqual(seen, { token: record.commitToken(0), bytes: 0 });
  record.close();
});

test('a record whose making fails is not there, and is made by the next that makes it; one that is there is left as it is', async () => {
  const file = await newRecordFile();
  await assert.rejects(makeRecordWhereThereIsNone(file, async () => { throw new Error('the work fails here'); }), /the work fails here/);
  const tokens = [];
  const noteToken = async (record) => tokens.push(record.commitToken(0));
  await makeRecordWhereThereIsNone(file, noteToken);
  await makeRecordWhereThereIsNone(file, noteToken);
  const record = openRecordForWriting(file, { clock: virtualClock() });
  assert.deepEqual(tokens, [record.commitToken(0)]);
  record.close();
});
