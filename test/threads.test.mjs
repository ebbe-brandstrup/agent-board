import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, newRecurringFact } from '../src/records.mjs';
import { currentThread, firstLineOf, threadFor } from '../src/threads.mjs';

const [owner, agent, other] = ['owner', 'run/agent', 'run/other'].map((text) => MemberId.parse(text));
const id = (letter) => BoardId.parse(`01JDQ0000000000000000000${letter}0`);
const [A, B, C, D, E] = ['A', 'B', 'C', 'D', 'E'].map(id);
const AT = '2026-12-19T10:00:00.000Z';
const STAMP = { project: 'agent-board', effort: 'owner-threads' };

const asks = (post, thread = post, more = {}) => newPost({ id: post, from: owner, to: agent, text: 'x', verifiedBy: 'credential', thread, stamp: STAMP, at: AT, threadOf: () => undefined, ...more });
const answers = (post, thread, more = {}) => asks(post, thread, { from: agent, to: owner, ...more });
let facts = 0;
const fact = (kind, about, more = {}) => newRecurringFact({ id: BoardId.parse(`01JDQ1000000000000000${String(facts += 1).padStart(5, '0')}`), number: facts, fact: kind, about, by: owner, at: AT, ...more });
const filed = (post, thread, more) => fact('filed', post, { thread, ...more });
const read = (post, by = owner) => newFact({ fact: 'read', about: post, by, at: AT });
const thread = (which, records, member = owner) => threadFor(member, { id: which, records });

test('a thread is its first and last post, who wrote last, what its member has not read, and what its first post was stamped with', () => {
  assert.deepEqual(thread(A, [asks(A), answers(B, A), read(B), answers(C, A)]), {
    id: A, project: 'agent-board', effort: 'owner-threads', firstLine: 'x', first: A, last: C, lastFrom: agent, unread: 1, finished: false, filings: { agent: 0, default: 0, unfiled: 0, aside: 0 }, kind: 'conversation', participants: [owner, agent],
  });
});

test('a thread is counted for the member it is asked for: what it sent is not unread, and what it was sent is until it reads it', () => {
  const records = [asks(A), answers(B, A)];
  assert.deepEqual([thread(A, records).unread, thread(A, records, agent).unread, thread(A, [...records, read(A, agent)], agent).unread], [1, 1, 0]);
});

test('A54 a returned message is not counted among a thread’s unread', () => {
  const returned = newFact({ fact: 'returned', about: B, by: owner, at: AT, successor: other });
  const undeliverable = newFact({ fact: 'undeliverable', about: C, by: owner, at: AT, state: 'offline' });
  assert.equal(thread(A, [asks(A), answers(B, A), answers(C, A), returned, undeliverable]).unread, 1);
});

test('records are taken in the order the board gives them, whatever their times say', () => {
  const late = '2026-12-19T12:00:00.000Z';
  const records = [asks(A, A, { at: late }), answers(B, A), fact('finished', A, { at: late }), filed(B, C, { at: late }), filed(B, A)];
  assert.deepEqual([thread(A, records).first, thread(A, records).last, thread(A, records).finished], [A, B, false]);
  assert.equal(currentThread(records[1], records).toString(), A.toString());
});

test('A38: a post is in the thread it was posted in until it is filed, and then in the one it was filed into last', () => {
  const post = answers(B, A);
  assert.deepEqual([[], [filed(B, C)], [filed(B, C), filed(B, D)], [filed(D, C)]].map((given) => currentThread(post, given).toString()), [A, C, D, A].map(String));
});

test('A38: a move takes the post to the other thread with its read fact', () => {
  const records = [asks(A), asks(C), answers(B, A), read(B), filed(B, C)];
  assert.deepEqual([thread(A, records).last, thread(C, records).last, thread(C, records).unread], [A, B, 0]);
});

test('A38: a post filed into a thread with its own id heads that thread', () => {
  const records = [asks(A), asks(B, A), filed(B, B)];
  assert.deepEqual([thread(A, records).last, thread(B, records).first, thread(B, records).last], [A, B, B]);
});

test('an older post moved into a thread changes neither its first post nor what it is about', () => {
  const records = [asks(A), answers(B, A), asks(C, C, { stamp: { effort: 'another' } }), filed(B, C)];
  assert.deepEqual([thread(C, records).first, thread(C, records).effort, thread(C, records).last], [C, 'another', C]);
});

test('a thread whose first post has moved out begins at the earliest post left', () => {
  const records = [asks(A), answers(B, A), answers(C, A), filed(A, D)];
  assert.deepEqual([thread(A, records).first, thread(A, records).last], [B, C]);
});

test('a post moved out and back counts once, where it is now', () => {
  const records = [asks(A), answers(B, A), asks(C), filed(B, C), filed(B, A)];
  assert.deepEqual([thread(A, records).last, thread(A, records).unread, thread(C, records).last, thread(C, records).unread], [B, 1, C, 0]);
});

const exchange = [asks(A), answers(B, A)];
const finished = fact('finished', A);
const openings = {
  'A39: a thread finished and then posted into is open': [[...exchange, finished, answers(C, A)], false],
  'A39: a thread finished and then filed into is open': [[...exchange, asks(C), finished, filed(C, A)], false],
  'A39: a thread finished and then moved out of is still finished': [[...exchange, finished, filed(B, C)], true],
  'a thread finished after its last post is finished': [[...exchange, finished], true],
  'a thread finished and reopened is open': [[...exchange, finished, fact('reopened', A)], false],
  'a thread reopened and finished again is finished': [[...exchange, finished, fact('reopened', A), fact('finished', A)], true],
  'a thread is not finished by the word on another': [[...exchange, asks(C), fact('finished', C)], false],
  'a thread finished is not opened by a post read since': [[...exchange, finished, read(B)], true],
};
for (const [title, [records, expected]] of Object.entries(openings)) {
  test(title, () => {
    assert.equal(thread(A, records).finished, expected);
  });
}

test('finished for one member is open for another', () => {
  assert.deepEqual([thread(A, [...exchange, finished]).finished, thread(A, [...exchange, finished], agent).finished], [true, false]);
});

test('A39: a thread emptied by moves is no thread, nor is one the member has no post in', () => {
  assert.equal(thread(A, [asks(A), filed(A, B)]), undefined);
  assert.equal(thread(A, [asks(A)], other), undefined);
});

test('a post between two others in a member’s thread is not counted, named or taken as reopening it', () => {
  const between = newPost({ id: C, from: agent, to: other, text: 'x', verifiedBy: 'credential', thread: A, at: AT, threadOf: () => undefined });
  const seen = thread(A, [...exchange, finished, between]);
  assert.deepEqual([seen.last, seen.finished, seen.participants], [B, true, [owner, agent]]);
  assert.deepEqual([thread(A, [...exchange, between], other).first, thread(A, [...exchange, between], agent).participants], [C, [owner, agent, other]]);
  const lateOwner = [answers(B, B, { to: other }), asks(C, B)];
  assert.deepEqual(thread(B, lateOwner, agent).participants, [owner, agent, other]);
});

test('A46: a thread is placed where its latest placed fact says, whole, and its posts keep their stamps', () => {
  const first = asks(A, A, { stamp: { project: 'lead' } });
  const place = (where) => fact('placed', A, where);
  const about = (records) => [thread(A, [first, ...records]).project, thread(A, [first, ...records]).effort];
  assert.deepEqual(about([]), ['lead', undefined]);
  assert.deepEqual(about([place({ project: 'p', effort: 'one' })]), ['p', 'one']);
  assert.deepEqual(about([place({ project: 'p', effort: 'one' }), place({ effort: 'two' })]), [undefined, 'two']);
  assert.deepEqual(about([fact('placed', B, { effort: 'one' })]), ['lead', undefined]);
  assert.equal(first.project, 'lead');
});

test('a thread whose agent is no longer defined keeps its stamps', () => {
  const gone = [asks(A), asks(B, A, { stamp: {} })];
  assert.deepEqual([thread(A, gone).project, thread(A, gone).effort], ['agent-board', 'owner-threads']);
});

test('a thread counts how its posts were filed, and no longer counts one that has been moved', () => {
  const records = [asks(A, A, { filedBy: 'default' }), answers(B, A, { filedBy: 'default' }), answers(C, A, { filedBy: 'agent' }), answers(D, D, { filedBy: 'unfiled' }), answers(E, A)];
  assert.deepEqual(thread(A, records).filings, { agent: 1, default: 2, unfiled: 0, aside: 0 });
  assert.deepEqual(thread(D, records).filings, { agent: 0, default: 0, unfiled: 1, aside: 0 });
  assert.deepEqual(thread(A, [...records, filed(D, A)]).filings, { agent: 1, default: 2, unfiled: 0, aside: 0 });
});

test('a thread is unfiled while it holds nothing but replies nobody has placed, and a conversation once the owner writes in it or files a post into it', () => {
  const stray = answers(A, A, { filedBy: 'unfiled' });
  assert.equal(thread(A, [stray]).kind, 'unfiled');
  assert.equal(thread(A, [stray, asks(B, A)]).kind, 'conversation');
  assert.equal(thread(A, [stray, answers(B, B, { filedBy: 'unfiled' }), filed(B, A)]).kind, 'conversation');
  assert.equal(thread(C, [asks(C), stray, filed(A, C)]).kind, 'conversation');
  assert.equal(thread(A, [answers(A, A, { filedBy: 'default' })]).kind, 'conversation');
});

test('A43: a thread of asides is an aside until the owner writes in it, a post is filed into it, or the agent posts to him there itself', () => {
  const aside = answers(A, A, { filedBy: 'aside' });
  assert.equal(thread(A, [aside]).kind, 'aside');
  assert.equal(thread(A, [aside, asks(B, A)]).kind, 'conversation');
  assert.equal(thread(A, [aside, answers(B, B, { filedBy: 'aside' }), filed(B, A)]).kind, 'conversation');
  assert.equal(thread(A, [aside, answers(B, A)]).kind, 'conversation');
});

test('a thread holding both unfiled and aside replies is a conversation', () => {
  assert.equal(thread(A, [answers(A, A, { filedBy: 'aside' }), answers(B, A, { filedBy: 'unfiled' })]).kind, 'conversation');
});

test('A74: firstLineOf takes the first non-empty line, normalizes control characters, trims, caps at 256 code units without splitting surrogate pairs, and omits empty text', () => {
  assert.equal(firstLineOf(''), undefined);
  assert.equal(firstLineOf('  \r\n\t\u2028\u2029  '), undefined);
  assert.equal(firstLineOf('\n\n  hello\tworld  \nsecond line'), 'hello world');
  assert.equal(firstLineOf('a'.repeat(300)), 'a'.repeat(256));
  const withEmojiAtBoundary = `${'a'.repeat(255)}😀rest`;
  const capped = firstLineOf(withEmojiAtBoundary);
  assert.equal(capped, 'a'.repeat(255));
  assert.equal(thread(A, [asks(A, A, { text: '   \n\t' })]).firstLine, undefined);
});

test('A70, A71, A72: threadFor with maySee computes an observed thread over visible posts alone, with unread 0 and finished false when the reader is not a party', () => {
  const between = newPost({ id: A, from: agent, to: other, text: 'agent to other', verifiedBy: 'credential', thread: A, at: AT, threadOf: () => undefined });
  const reply = newPost({ id: B, from: other, to: agent, text: 'other to agent', verifiedBy: 'credential', thread: A, at: AT, threadOf: () => undefined });
  const observed = threadFor(owner, { id: A, records: [between, reply], maySee: () => true });
  assert.deepEqual([observed.first, observed.last, observed.lastFrom, observed.firstLine, observed.unread, observed.finished, observed.participants], [A, B, other, 'agent to other', 0, false, [agent, other]]);

  const readOnlyAgent = threadFor(owner, { id: A, records: [between, reply], maySee: (post) => post.from.equals(agent) });
  assert.deepEqual([readOnlyAgent.first, readOnlyAgent.last, readOnlyAgent.lastFrom, readOnlyAgent.firstLine, readOnlyAgent.participants], [A, A, agent, 'agent to other', [agent, other]]);
  const readOnlyOther = threadFor(owner, { id: A, records: [between, reply], maySee: (post) => post.from.equals(other) });
  assert.deepEqual([readOnlyOther.first, readOnlyOther.last, readOnlyOther.firstLine], [B, B, 'other to agent']);
});

test('A72: finished is false when the reader once finished the thread but its own posts were later moved out', () => {
  const between = newPost({ id: B, from: agent, to: other, text: 'stays', verifiedBy: 'credential', thread: A, at: AT, threadOf: () => undefined });
  const records = [asks(A), between, fact('finished', A), filed(A, C)];
  const observed = threadFor(owner, { id: A, records, maySee: () => true });
  assert.deepEqual([observed.first, observed.finished, observed.unread], [B, false, 0]);
});
