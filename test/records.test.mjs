import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { newPost, newFact, newRecurringFact, facts, serialiseRecord, parseRecord } from '../src/records.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

const builder = MemberId.parse('run/builder');
const critic = MemberId.parse('run/critic');
const noThreads = () => undefined;
const [m1, m2, m3, m4, m5, m6, t1] = ['01JDQ00000000000000000000A', '01JDQ00000000000000000000B', '01JDQ00000000000000000000C', '01JDQ00000000000000000000D',
  '01JDQ00000000000000000000E', '01JDQ00000000000000000000F', '01JDQ00000000000000000000T'].map((text) => BoardId.parse(text));

const first = newPost({ id: m1, from: builder, to: critic, text: 'ready for review', verifiedBy: 'grants-alone', at: '2026-11-27T10:00:00.000Z', threadOf: noThreads });
const threads = new Map([[m1.toString(), t1]]);
const reply = newPost({
  id: m2, from: critic, to: builder, text: 'two findings', verifiedBy: 'os-user', replyTo: m1, at: '2026-11-27T10:05:00.000Z',
  threadOf: (id) => threads.get(id.toString()),
});

test('a first post starts a thread whose id is its own id', () => {
  assert.equal(first.kind, 'post');
  assert.ok(first.thread.equals(m1));
  assert.equal(first.replyTo, undefined);
});

test("a reply carries its parent's thread", () => {
  assert.ok(reply.thread.equals(t1));
  assert.ok(reply.replyTo.equals(m1));
});

test('a reply to a parent the thread lookup does not know is refused', () => {
  assert.throws(
    () => newPost({ id: m3, from: critic, to: builder, text: 'x', verifiedBy: 'credential', replyTo: m6, at: '2026-11-27T10:00:00.000Z', threadOf: noThreads }),
    refusedAs('unknown-parent'),
  );
});

test('a post and a fact take member ids as values only; text is refused as bad-member', () => {
  const at = '2026-11-27T10:00:00.000Z';
  assert.deepStrictEqual(newPost({ id: m4, from: builder, to: critic, text: 'x', verifiedBy: 'credential', at, threadOf: noThreads }).from, builder);
  for (const [from, to] of [['run/builder', critic], [builder, 'run/critic']]) {
    assert.throws(() => newPost({ id: m5, from, to, text: 'x', verifiedBy: 'credential', at, threadOf: noThreads }), refusedAs('bad-member'));
  }
  assert.throws(() => newFact({ fact: 'read', about: m1, by: 'run/critic', at }), refusedAs('bad-member'));
});

const badTimes = ['27 November', '2026-11-27T10:00:00Z', '+010000-01-01T00:00:00.000Z', '2026-11-27T10:00:00.000+01:00', '2026-02-30T10:00:00.000Z'];

test('a post without a board id, text or exact UTC time with a four-digit year is refused as bad-record', () => {
  const post = { id: m6, from: builder, to: critic, text: 'x', verifiedBy: 'credential', at: '2026-11-27T10:00:00.000Z', threadOf: noThreads };
  for (const broken of [{ id: '' }, { id: undefined }, { id: m6.toString() }, { text: 7 }, { text: undefined }, { replyTo: 9 }, { replyTo: m1.toString() }, ...badTimes.map((at) => ({ at }))]) {
    assert.throws(() => newPost({ ...post, ...broken }), refusedAs('bad-record'), JSON.stringify(broken));
  }
});

test('a post records what the board verified its sender by, the operating-system user, the credential or the grants alone, and refuses anything else as bad-record', () => {
  const post = { id: m6, from: builder, to: critic, text: 'x', at: '2026-11-27T10:00:00.000Z', threadOf: noThreads };
  for (const verifiedBy of ['os-user', 'credential', 'grants-alone']) assert.equal(newPost({ ...post, verifiedBy }).verifiedBy, verifiedBy);
  for (const verifiedBy of [undefined, '', 'board', 'grants', 7]) assert.throws(() => newPost({ ...post, verifiedBy }), refusedAs('bad-record'), JSON.stringify(verifiedBy));
  assert.throws(() => parseRecord(JSON.stringify({ ...JSON.parse(serialiseRecord(first)), verifiedBy: 'trust-me' })), refusedAs('bad-record'));
});

test('a fact without a subject board id or exact UTC time with a four-digit year is refused as bad-record', () => {
  const read = { fact: 'read', about: m1, by: critic, at: '2026-11-27T10:00:00.000Z' };
  for (const broken of [{ about: '' }, { about: undefined }, { about: m1.toString() }, ...badTimes.map((at) => ({ at }))]) {
    assert.throws(() => newFact({ ...read, ...broken }), refusedAs('bad-record'), JSON.stringify(broken));
  }
});

test('records are immutable', () => {
  assert.throws(() => { first.text = 'changed'; }, TypeError);
});

test('a fact is a record of kind fact naming its own kind', () => {
  const read = newFact({ fact: 'read', about: m1, by: critic, at: '2026-11-27T10:01:00.000Z' });
  assert.equal(read.kind, 'fact');
  assert.equal(read.fact, 'read');
  assert.ok(read.about.equals(m1));
  assert.ok(read.by.equals(critic));
});

test("a fact's id is its message's id and its kind, whoever records it", () => {
  const read = newFact({ fact: 'read', about: m1, by: critic, at: '2026-11-27T10:01:00.000Z' });
  assert.equal(read.id, m1.factId('read'));
  assert.equal(newFact({ fact: 'read', about: m1, by: builder, at: '2026-11-27T11:00:00.000Z' }).id, read.id);
});

test('a fact of an unknown kind is refused as bad-fact', () => {
  assert.throws(() => newFact({ fact: 'liked', about: m1, by: critic, at: '2026-11-27T10:01:00.000Z' }), refusedAs('bad-fact'));
});

const delivered = newFact({ fact: 'delivered', about: m1, by: builder, at: '2026-11-27T10:00:00.010Z' });
const read = newFact({ fact: 'read', about: m1, by: critic, at: '2026-11-27T10:01:00.000Z' });

test('the facts of a message report it delivered, read and answered at the time of each fact, and a reply alone answers nothing', () => {
  const answered = newFact({ fact: 'answered', about: m1, by: critic, at: '2026-11-27T10:05:00.000Z' });
  assert.deepEqual(facts([first, delivered, read, reply, answered], m1), {
    delivered: '2026-11-27T10:00:00.010Z',
    read: '2026-11-27T10:01:00.000Z',
    answered: '2026-11-27T10:05:00.000Z',
  });
  assert.deepEqual(facts([first, delivered, reply], m1), { delivered: '2026-11-27T10:00:00.010Z' });
});

test('a message with no facts and no reply has no times', () => {
  assert.deepEqual(facts([first, reply], m2), {});
});

test('a time is the earliest fact of its kind about the message', () => {
  const answeredEarlier = newFact({ fact: 'answered', about: m1, by: critic, at: '2026-11-27T10:04:00.000Z' });
  const answeredLater = newFact({ fact: 'answered', about: m1, by: critic, at: '2026-11-27T10:09:00.000Z' });
  assert.equal(facts([first, answeredLater, answeredEarlier], m1).answered, '2026-11-27T10:04:00.000Z');
  assert.equal(facts([first, answeredEarlier, answeredLater], m1).answered, '2026-11-27T10:04:00.000Z');
});

test('a repeated fact reports its earliest time, whatever order the records are in', () => {
  const readAgain = newFact({ fact: 'read', about: m1, by: critic, at: '2026-11-27T10:00:30.000Z' });
  assert.equal(facts([read, readAgain], m1).read, '2026-11-27T10:00:30.000Z');
  assert.equal(facts([readAgain, read], m1).read, '2026-11-27T10:00:30.000Z');
});

test('facts about other messages do not count', () => {
  const readOther = newFact({ fact: 'read', about: m2, by: builder, at: '2026-11-27T10:06:00.000Z' });
  assert.deepEqual(facts([first, readOther], m1), {});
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
    kind: 'post', id: m1.toString(), from: 'run/builder', to: 'run/critic', text: 'ready for review', verifiedBy: 'grants-alone', thread: m1.toString(), at: '2026-11-27T10:00:00.000Z',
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
  [JSON.stringify({ ...goodFact, id: m2.factId('read') }), 'bad-record', /id/],
  [JSON.stringify({ ...goodFact, id: m1.factId('delivered') }), 'bad-record', /id/],
  [JSON.stringify({ ...good, id: 'm2' }), 'bad-record', /ULID/],
  [JSON.stringify({ ...good, replyTo: 'm1' }), 'bad-record', /ULID/],
  [JSON.stringify({ ...good, from: 'a b' }), 'bad-member', /a b/],
];

for (const [line, code, reason] of malformed) {
  test(`a malformed record is refused as ${code}: ${line}`, () => {
    assert.throws(() => parseRecord(line), (error) => error instanceof BoardRefusal && error.code === code && reason.test(error.message));
  });
}

const at = '2026-11-27T11:00:00.000Z';
const postOf = (given) => newPost({ id: m3, from: builder, to: critic, text: 'x', verifiedBy: 'credential', at, threadOf: (id) => threads.get(id.toString()), ...given });

test('A34: a post names its thread, else its parent’s, else its own', () => {
  assert.ok(postOf({ thread: m6, replyTo: m1 }).thread.equals(m6));
  assert.ok(postOf({ thread: m6 }).thread.equals(m6));
  assert.ok(postOf({ replyTo: m1 }).thread.equals(t1));
  assert.ok(postOf({}).thread.equals(m3));
});

test('a given thread that is not a board id is refused as bad-record, and a given thread does not excuse an unknown parent', () => {
  assert.throws(() => postOf({ thread: m6.toString() }), refusedAs('bad-record'));
  assert.throws(() => postOf({ thread: m6, replyTo: m5 }), refusedAs('unknown-parent'));
});

const carryingAll = () => postOf({
  thread: m6, fields: { topic: 'CI', question: { source: 'decisions', id: '7' } }, stamp: { project: 'agent-board', effort: 'owner-threads' },
  attachments: ['/inbox/m3/plan.md'], filedBy: 'agent', verifiedBy: 'recorded', recordedBy: critic,
});

test('a post carries its fields, stamp, attachments, filing and recorder, and reads back equal from its line', () => {
  const carrying = carryingAll();
  assert.deepEqual(JSON.parse(serialiseRecord(carrying)), {
    kind: 'post', id: m3.toString(), from: 'run/builder', to: 'run/critic', text: 'x', verifiedBy: 'recorded', recordedBy: 'run/critic', thread: m6.toString(), at,
    project: 'agent-board', effort: 'owner-threads', fields: { topic: 'CI', question: { source: 'decisions', id: '7' } }, attachments: ['/inbox/m3/plan.md'], filedBy: 'agent',
  });
  assert.deepStrictEqual(parseRecord(serialiseRecord(carrying)), carrying);
  assert.throws(() => carrying.attachments.push('/x'), TypeError);
});

test('a post stamped with a project alone, or with nothing, carries no effort', () => {
  assert.deepEqual([postOf({ stamp: { project: 'agent-board' } })].map(({ project, effort }) => [project, effort]), [['agent-board', undefined]]);
  assert.deepEqual(Object.keys(postOf({ stamp: {} })), Object.keys(postOf({})));
});

test('A35: a post whose fields give a project or effort is refused as bad-field, made or read back', () => {
  assert.throws(() => postOf({ fields: { project: 'x' } }), refusedAs('bad-field'));
  assert.throws(() => parseRecord(JSON.stringify({ ...JSON.parse(serialiseRecord(postOf({}))), fields: { effort: 'x' } })), refusedAs('bad-field'));
});

test('a recorded post names its recorder, and no other post does', () => {
  assert.ok(postOf({ verifiedBy: 'recorded', recordedBy: critic }).recordedBy.equals(critic));
  assert.throws(() => postOf({ verifiedBy: 'recorded' }), refusedAs('bad-record'));
  assert.throws(() => postOf({ verifiedBy: 'credential', recordedBy: critic }), refusedAs('bad-record'));
  assert.throws(() => postOf({ verifiedBy: 'recorded', recordedBy: 'run/critic' }), refusedAs('bad-member'));
});

test('a post may be filed as an aside', () => {
  assert.equal(postOf({ filedBy: 'aside' }).filedBy, 'aside');
});

test('a post with a filing that is not one, a stamp of two lines, or attachments that are not absolute paths is refused as bad-record', () => {
  for (const broken of [{ filedBy: 'owner' }, { stamp: { project: 'a\nb' } }, { stamp: { effort: '' } }, { attachments: [] }, { attachments: ['plan.md'] }, { attachments: ['/a\nb'] }, { attachments: [7] }]) {
    assert.throws(() => postOf(broken), refusedAs('bad-record'), JSON.stringify(broken));
  }
});

const filedInto = (thread, id) => newRecurringFact({ id, fact: 'filed', about: m1, by: critic, at, thread });

test('two filed facts about one post are two records, and one id is one record', () => {
  const [one, two, again] = [filedInto(m2, m4), filedInto(m3, m5), filedInto(m2, m4)];
  assert.ok(!one.id.equals(two.id));
  assert.deepStrictEqual(again, one);
});

test('a recurring fact carries what its kind takes, under its own id, and reads back equal from its line', () => {
  const made = [
    filedInto(m2, m4),
    newRecurringFact({ id: m4, fact: 'placed', about: m1, by: critic, at, project: 'agent-board' }),
    newRecurringFact({ id: m4, fact: 'placed', about: m1, by: critic, at, effort: 'owner-threads' }),
    newRecurringFact({ id: m4, fact: 'finished', about: m1, by: critic, at }),
    newRecurringFact({ id: m4, fact: 'reopened', about: m1, by: critic, at }),
  ];
  const shared = { kind: 'fact', id: m4.toString(), about: m1.toString(), by: 'run/critic', at };
  assert.deepEqual(made.map((fact) => JSON.parse(serialiseRecord(fact))), [
    { ...shared, fact: 'filed', thread: m2.toString() }, { ...shared, fact: 'placed', project: 'agent-board' }, { ...shared, fact: 'placed', effort: 'owner-threads' },
    { ...shared, fact: 'finished' }, { ...shared, fact: 'reopened' },
  ]);
  for (const fact of made) assert.deepStrictEqual(parseRecord(serialiseRecord(fact)), fact);
});

test('a placed fact with neither project nor effort, a filed fact with no thread, and a fact given what its kind does not take are refused as bad-record', () => {
  const fact = { id: m4, about: m1, by: critic, at };
  for (const broken of [{ fact: 'placed' }, { fact: 'filed' }, { fact: 'finished', thread: m2 }, { fact: 'filed', thread: m2, project: 'x' }, { fact: 'finished', id: m4.toString() }, { fact: 'finished', about: undefined }]) {
    assert.throws(() => newRecurringFact({ ...fact, ...broken }), refusedAs('bad-record'), JSON.stringify(broken));
  }
});

test('a fact a post has once is not made as a recurring one, nor a recurring one as a fact a post has once', () => {
  assert.throws(() => newRecurringFact({ id: m4, fact: 'read', about: m1, by: critic, at }), refusedAs('bad-fact'));
  assert.throws(() => newFact({ fact: 'finished', about: m1, by: critic, at }), refusedAs('bad-fact'));
});

test('the times of a message hold no recurring fact about it', () => {
  const finished = newRecurringFact({ id: m4, fact: 'finished', about: m1, by: critic, at });
  assert.deepEqual(facts([read, filedInto(m2, m5), finished], m1), { read: '2026-11-27T10:01:00.000Z' });
});

test('a record made before these fields parses, as a post and as a fact', () => {
  const post = `{"kind":"post","id":"${m1}","from":"run/builder","to":"run/critic","text":"hi","verifiedBy":"os-user","thread":"${m1}","at":"${at}"}`;
  const fact = `{"kind":"fact","id":"${m1}.read","fact":"read","about":"${m1}","by":"run/critic","at":"${at}"}`;
  assert.deepEqual([post, fact].map((line) => serialiseRecord(parseRecord(line))), [post, fact]);
});
