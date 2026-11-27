import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newPost, newFact, facts, serialiseRecord, parseRecord } from '../src/records.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

const builder = MemberId.parse('run/builder');
const critic = MemberId.parse('run/critic');
const noThreads = () => undefined;

const first = newPost({ id: 'm1', from: builder, to: critic, text: 'ready for review', at: '2026-11-27T10:00:00.000Z', threadOf: noThreads });
const threads = new Map([['m1', 't-of-m1']]);
const reply = newPost({
  id: 'm2', from: critic, to: builder, text: 'two findings', replyTo: 'm1', at: '2026-11-27T10:05:00.000Z',
  threadOf: (id) => threads.get(id),
});

test('a first post starts a thread whose id is its own id', () => {
  assert.equal(first.kind, 'post');
  assert.equal(first.thread, 'm1');
  assert.equal(first.replyTo, undefined);
});

test("a reply carries its parent's thread", () => {
  assert.equal(reply.thread, 't-of-m1');
  assert.equal(reply.replyTo, 'm1');
});

test('a reply to a parent the thread lookup does not know is refused', () => {
  assert.throws(
    () => newPost({ id: 'm3', from: critic, to: builder, text: 'x', replyTo: 'nope', at: '2026-11-27T10:00:00.000Z', threadOf: noThreads }),
    refusedAs('unknown-parent'),
  );
});

test('a post and a fact take member ids as values only; text is refused as bad-member', () => {
  const at = '2026-11-27T10:00:00.000Z';
  assert.deepStrictEqual(newPost({ id: 'm4', from: builder, to: critic, text: 'x', at, threadOf: noThreads }).from, builder);
  for (const [from, to] of [['run/builder', critic], [builder, 'run/critic']]) {
    assert.throws(() => newPost({ id: 'm5', from, to, text: 'x', at, threadOf: noThreads }), refusedAs('bad-member'));
  }
  assert.throws(() => newFact({ id: 'f', fact: 'read', about: 'm1', by: 'run/critic', at }), refusedAs('bad-member'));
});

const badTimes = ['27 November', '2026-11-27T10:00:00Z', '+010000-01-01T00:00:00.000Z', '2026-11-27T10:00:00.000+01:00', '2026-02-30T10:00:00.000Z'];

test('a post without an id, text or exact UTC time with a four-digit year is refused as bad-record', () => {
  const post = { id: 'm6', from: builder, to: critic, text: 'x', at: '2026-11-27T10:00:00.000Z', threadOf: noThreads };
  for (const broken of [{ id: '' }, { id: undefined }, { text: 7 }, { text: undefined }, { replyTo: 9 }, ...badTimes.map((at) => ({ at }))]) {
    assert.throws(() => newPost({ ...post, ...broken }), refusedAs('bad-record'), JSON.stringify(broken));
  }
});

test('a fact without an id, a subject or exact UTC time with a four-digit year is refused as bad-record', () => {
  const read = { id: 'f', fact: 'read', about: 'm1', by: critic, at: '2026-11-27T10:00:00.000Z' };
  for (const broken of [{ id: '' }, { id: undefined }, { about: '' }, ...badTimes.map((at) => ({ at }))]) {
    assert.throws(() => newFact({ ...read, ...broken }), refusedAs('bad-record'), JSON.stringify(broken));
  }
});

test('records are immutable', () => {
  assert.throws(() => { first.text = 'changed'; }, TypeError);
});

test('a fact is a record of kind fact naming its own kind', () => {
  const read = newFact({ id: 'f1', fact: 'read', about: 'm1', by: critic, at: '2026-11-27T10:01:00.000Z' });
  assert.equal(read.kind, 'fact');
  assert.equal(read.fact, 'read');
  assert.equal(read.about, 'm1');
  assert.ok(read.by.equals(critic));
});

test('a fact of an unknown kind is refused as bad-fact', () => {
  assert.throws(() => newFact({ id: 'f2', fact: 'liked', about: 'm1', by: critic, at: '2026-11-27T10:01:00.000Z' }), refusedAs('bad-fact'));
});

const delivered = newFact({ id: 'f3', fact: 'delivered', about: 'm1', by: builder, at: '2026-11-27T10:00:00.010Z' });
const read = newFact({ id: 'f4', fact: 'read', about: 'm1', by: critic, at: '2026-11-27T10:01:00.000Z' });

test('the facts of a message with a reply report it delivered, read and answered at the reply', () => {
  assert.deepEqual(facts([first, delivered, read, reply], 'm1'), {
    delivered: '2026-11-27T10:00:00.010Z',
    read: '2026-11-27T10:01:00.000Z',
    answered: '2026-11-27T10:05:00.000Z',
  });
});

test('a message with no facts and no reply has no times', () => {
  assert.deepEqual(facts([first, reply], 'm2'), {});
});

test('answered is the earliest of the reply posts and explicit answered facts about the message', () => {
  const answeredEarlier = newFact({ id: 'f5', fact: 'answered', about: 'm1', by: critic, at: '2026-11-27T10:04:00.000Z' });
  const answeredLater = newFact({ id: 'f6', fact: 'answered', about: 'm1', by: critic, at: '2026-11-27T10:09:00.000Z' });
  assert.equal(facts([first, reply, answeredEarlier], 'm1').answered, '2026-11-27T10:04:00.000Z');
  assert.equal(facts([first, answeredEarlier, reply], 'm1').answered, '2026-11-27T10:04:00.000Z');
  assert.equal(facts([first, answeredLater, reply], 'm1').answered, '2026-11-27T10:05:00.000Z');
  assert.equal(facts([first, reply, answeredLater], 'm1').answered, '2026-11-27T10:05:00.000Z');
  assert.equal(facts([first, answeredLater], 'm1').answered, '2026-11-27T10:09:00.000Z');
});

test('a repeated fact reports its earliest time, whatever order the records are in', () => {
  const readAgain = newFact({ id: 'f7', fact: 'read', about: 'm1', by: critic, at: '2026-11-27T10:00:30.000Z' });
  assert.equal(facts([read, readAgain], 'm1').read, '2026-11-27T10:00:30.000Z');
  assert.equal(facts([readAgain, read], 'm1').read, '2026-11-27T10:00:30.000Z');
});

test('facts about other messages do not count', () => {
  const readOther = newFact({ id: 'f8', fact: 'read', about: 'm2', by: builder, at: '2026-11-27T10:06:00.000Z' });
  assert.deepEqual(facts([first, readOther], 'm1'), {});
});

test('a record serialises to one JSON line holding member ids as text, and parses back equal', () => {
  for (const record of [first, reply, read]) {
    const line = serialiseRecord(record);
    assert.ok(!line.includes('\n'));
    const plain = JSON.parse(line);
    assert.equal(typeof plain[record.kind === 'post' ? 'from' : 'by'], 'string');
    assert.deepStrictEqual(parseRecord(line), record);
  }
  assert.deepEqual(JSON.parse(serialiseRecord(first)), {
    kind: 'post', id: 'm1', from: 'run/builder', to: 'run/critic', text: 'ready for review', thread: 'm1', at: '2026-11-27T10:00:00.000Z',
  });
});

test('a record whose member id differs does not parse back deep-equal', () => {
  const other = JSON.stringify({ ...JSON.parse(serialiseRecord(first)), to: 'run/orchestrator' });
  assert.notDeepStrictEqual(parseRecord(other), first);
});

const good = JSON.parse(serialiseRecord(reply));
const goodFact = JSON.parse(serialiseRecord(read));
const malformed = [
  ['not json', 'bad-record', /one line of JSON/],
  ['[]', 'bad-record', /must be a JSON object/],
  ['7', 'bad-record', /must be a JSON object/],
  [JSON.stringify({ ...good, kind: 'note' }), 'bad-record', /names the kind "note"/],
  [JSON.stringify({ ...good, kind: ['post'] }), 'bad-record', /names the kind \["post"\]/],
  [JSON.stringify({ ...good, thread: undefined }), 'bad-record', /needs thread/],
  [JSON.stringify({ ...good, extra: true }), 'bad-record', /does not take extra/],
  [JSON.stringify({ ...good, at: '+010000-01-01T00:00:00.000Z' }), 'bad-record', /time/],
  [JSON.stringify({ ...goodFact, fact: 'liked' }), 'bad-fact', /liked/],
  [JSON.stringify({ ...good, from: 'a b' }), 'bad-member', /a b/],
];

for (const [line, code, reason] of malformed) {
  test(`a malformed record is refused as ${code}: ${line}`, () => {
    assert.throws(() => parseRecord(line), (error) => error instanceof BoardRefusal && error.code === code && reason.test(error.message));
  });
}
