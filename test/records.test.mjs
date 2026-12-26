import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { FACT_KINDS, factAnswer, factKey, isFactKey, isSettledAsRecorded, meaningOfState, newFact, newPost, newRecurringFact, parseFactOf, parseRecord, serialiseRecord } from '../src/records.mjs';
import { isUnread, mayRecordOutcome, meaningOfReturned, meaningOfUndeliverable, OUTCOME_KINDS, outcomeOf } from '../src/outcomes.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { heldFacts } from '../src/unreadable.mjs';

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

const read = newFact({ fact: 'read', about: m1, by: critic, at: '2026-11-27T10:01:00.000Z' });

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

const filedInto = (thread, id) => newRecurringFact({ id, number: 1, fact: 'filed', about: m1, by: critic, at, thread });

test('two filed facts about one post are two records, and one id is one record', () => {
  const [one, two, again] = [filedInto(m2, m4), filedInto(m3, m5), filedInto(m2, m4)];
  assert.ok(!one.id.equals(two.id));
  assert.deepStrictEqual(again, one);
});

test('a recurring fact carries what its kind takes, under its own id, and reads back equal from its line', () => {
  const made = [
    filedInto(m2, m4),
    newRecurringFact({ id: m4, number: 1, fact: 'placed', about: m1, by: critic, at, project: 'agent-board' }),
    newRecurringFact({ id: m4, number: 1, fact: 'placed', about: m1, by: critic, at, effort: 'owner-threads' }),
    newRecurringFact({ id: m4, number: 1, fact: 'finished', about: m1, by: critic, at }),
    newRecurringFact({ id: m4, number: 1, fact: 'reopened', about: m1, by: critic, at }),
  ];
  const shared = { kind: 'fact', id: m4.toString(), about: m1.toString(), by: 'run/critic', at, number: 1 };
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

test("a recurring fact holds its number in its message's log, a whole number above 0, and is held under it as a fact a post has once is held under its kind", () => {
  const second = newRecurringFact({ id: m4, number: 2, fact: 'finished', about: m1, by: critic, at });
  assert.deepEqual([second.number, factKey(second), factKey(newFact({ fact: 'read', about: m1, by: critic, at }))], [2, '2', 'read']);
  for (const number of [undefined, 0, 1.5, '1']) assert.throws(() => newRecurringFact({ id: m4, number, fact: 'finished', about: m1, by: critic, at }), refusedAs('bad-record'), String(number));
});

test('a fact is read back only from the key it is held under', () => {
  const line = serialiseRecord(newRecurringFact({ id: m4, number: 2, fact: 'finished', about: m1, by: critic, at }));
  assert.equal(parseFactOf(line, { id: m1, key: '2' }).number, 2);
  for (const held of [{ id: m1, key: '1' }, { id: m1, key: 'finished' }, { id: m4, key: '2' }]) assert.throws(() => parseFactOf(line, held), refusedAs('bad-record'), JSON.stringify(held));
});

test('a key a fact is held under is a kind a post has once or a number from 1 on, and nothing else', () => {
  assert.deepEqual(['read', 'undeliverable', '1', '12', 'filed', '0', '01', '-1', '1.5', '', undefined].map(isFactKey), [true, true, true, true, false, false, false, false, false, false, false]);
});

test('a fact a post has once is not made as a recurring one, nor a recurring one as a fact a post has once', () => {
  assert.throws(() => newRecurringFact({ id: m4, number: 1, fact: 'read', about: m1, by: critic, at }), refusedAs('bad-fact'));
  assert.throws(() => newFact({ fact: 'finished', about: m1, by: critic, at }), refusedAs('bad-fact'));
});

test('a record made before these fields parses, as a post and as a fact', () => {
  const post = `{"kind":"post","id":"${m1}","from":"run/builder","to":"run/critic","text":"hi","verifiedBy":"os-user","thread":"${m1}","at":"${at}"}`;
  const fact = `{"kind":"fact","id":"${m1}.read","fact":"read","about":"${m1}","by":"run/critic","at":"${at}"}`;
  assert.deepEqual([post, fact].map((line) => serialiseRecord(parseRecord(line))), [post, fact]);
});

/** Facts held of a message, by kind. */
const holding = (...kinds) => Object.fromEntries(kinds.map((kind) => [kind, at]));

const STATES = ['working', 'listening', 'deaf', 'offline'];
const undeliverable = () => newFact({ fact: 'undeliverable', about: m1, by: critic, at: '2026-11-27T10:05:00.000Z', state: 'deaf', since: '2026-11-27T10:00:00.000Z' });

const returned = () => newFact({ fact: 'returned', about: m1, by: critic, at: '2026-11-27T10:06:00.000Z', successor: builder });

test('an undeliverable fact is a kind of fact carrying the state and since of the member it could not be delivered to', () => {
  assert.deepEqual([...FACT_KINDS].sort(), ['answered', 'delivered', 'read', 'returned', 'undeliverable']);
  assert.deepEqual((({ fact, id, state, since }) => [fact, id, state, since])(undeliverable()), ['undeliverable', m1.factId('undeliverable'), 'deaf', '2026-11-27T10:00:00.000Z']);
});

test('a returned fact round-trips with its successor, and is refused without one or with text that is no member id', () => {
  assert.deepEqual(JSON.parse(serialiseRecord(returned())), {
    kind: 'fact', id: m1.factId('returned'), fact: 'returned', about: m1.toString(), by: 'run/critic', at: '2026-11-27T10:06:00.000Z', successor: 'run/builder',
  });
  assert.deepStrictEqual(parseRecord(serialiseRecord(returned())), returned());
  const given = { fact: 'returned', about: m1, by: critic, at };
  assert.throws(() => newFact(given), refusedAs('bad-record'));
  assert.throws(() => newFact({ ...given, successor: 'run/builder' }), refusedAs('bad-member'));
  assert.throws(() => parseRecord(JSON.stringify({ ...JSON.parse(serialiseRecord(returned())), successor: 'a b' })), refusedAs('bad-member'));
  assert.throws(() => newFact({ ...given, fact: 'read', successor: builder }), refusedAs('bad-record'));
});

test('an undeliverable fact round-trips with its state and since, and with no since where the state had none', () => {
  const sinceUnknown = newFact({ fact: 'undeliverable', about: m2, by: builder, at: '2026-11-27T10:05:00.000Z', state: 'deaf' });
  for (const record of [undeliverable(), sinceUnknown]) assert.deepStrictEqual(parseRecord(serialiseRecord(record)), record);
  assert.deepEqual(JSON.parse(serialiseRecord(undeliverable())), {
    kind: 'fact', id: m1.factId('undeliverable'), fact: 'undeliverable', about: m1.toString(), by: 'run/critic', at: '2026-11-27T10:05:00.000Z', state: 'deaf', since: '2026-11-27T10:00:00.000Z',
  });
  assert.equal('since' in sinceUnknown, false);
});

test('an undeliverable fact takes each state a member can be in', () => {
  for (const state of STATES) assert.equal(newFact({ fact: 'undeliverable', about: m1, by: critic, at: '2026-11-27T10:05:00.000Z', state }).state, state);
});

test('an undeliverable fact without a state, with one no member can be in, or with a since that is no time is refused bad-record', () => {
  const fact = { fact: 'undeliverable', about: m1, by: critic, at: '2026-11-27T10:05:00.000Z', state: 'deaf' };
  for (const broken of [{ state: undefined }, { state: '' }, { state: 'asleep' }, { state: 7 }, ...badTimes.map((since) => ({ since }))]) {
    assert.throws(() => newFact({ ...fact, ...broken }), refusedAs('bad-record'), JSON.stringify(broken));
  }
});

test('a fact of any kind but undeliverable carrying a state or a since is refused bad-record', () => {
  for (const kind of ['delivered', 'read', 'answered']) {
    for (const extra of [{ state: 'deaf' }, { since: '2026-11-27T10:00:00.000Z' }]) {
      assert.throws(() => newFact({ fact: kind, about: m1, by: critic, at: '2026-11-27T10:01:00.000Z', ...extra }), refusedAs('bad-record'), `${kind} ${JSON.stringify(extra)}`);
      const line = JSON.stringify({ ...JSON.parse(serialiseRecord(newFact({ fact: kind, about: m1, by: critic, at: '2026-11-27T10:01:00.000Z' }))), ...extra });
      assert.throws(() => parseRecord(line), refusedAs('bad-record'), line);
    }
  }
});

test("a fact's answer is its time, and an undeliverable fact's is its time, state and since with what it means", () => {
  const outcome = { isOutcome: true };
  assert.equal(factAnswer(read, outcome), '2026-11-27T10:01:00.000Z');
  assert.deepEqual(factAnswer(undeliverable(), outcome), { at: '2026-11-27T10:05:00.000Z', state: 'deaf', since: '2026-11-27T10:00:00.000Z', means: meaningOfUndeliverable('deaf') });
  assert.deepEqual(Object.keys(factAnswer(newFact({ fact: 'undeliverable', about: m1, by: critic, at: '2026-11-27T10:05:00.000Z', state: 'offline' }), outcome)), ['at', 'state', 'means']);
});

test("a returned fact's answer names the successor and what it means", () => {
  assert.deepEqual(factAnswer(returned(), { isOutcome: true }), { at: '2026-11-27T10:06:00.000Z', successor: builder, means: meaningOfReturned(critic, builder) });
  for (const part of [
    /^run\/critic was retired while the board held no read of this message/, /only listens may have handled it, so ask before giving the work out again/,
    /run\/builder takes the place of run\/critic: any other member writes to run\/builder instead/, /the text stays on the board, and `board show` gives it/,
    /a session already handed it may still read it, and a read recorded later means it was read after all/,
  ]) assert.match(meaningOfReturned(critic, builder), part);
});

const carried = {
  undeliverable: { at: '2026-11-27T10:05:00.000Z', state: 'deaf', since: '2026-11-27T10:00:00.000Z' },
  returned: { at: '2026-11-27T10:06:00.000Z', successor: builder },
};
const factsHeld = (...facts) => ({ ...heldFacts(facts.map((fact) => [factKey(fact), () => fact])) });

test("A52 only a message's outcome says what to do", () => {
  const means = { returned: meaningOfReturned(critic, builder), undeliverable: meaningOfUndeliverable('deaf') };
  assert.deepEqual(factsHeld(undeliverable(), returned()), { undeliverable: carried.undeliverable, returned: { ...carried.returned, means: means.returned } });
  assert.deepEqual(factsHeld(returned(), read), { returned: carried.returned, read: read.at });
  assert.deepEqual(factsHeld(undeliverable(), read), { undeliverable: carried.undeliverable, read: read.at });
  assert.deepEqual(factsHeld(undeliverable()), { undeliverable: { ...carried.undeliverable, means: means.undeliverable } });
});

test('A52 a fact held that cannot be read still outranks the ones below it', () => {
  const facts = heldFacts([['read', () => { throw new BoardRefusal('bad-record', 'damaged'); }], ['undeliverable', undeliverable]]);
  assert.deepEqual(facts.undeliverable, carried.undeliverable);
});

test("A32 an undeliverable message's meaning names the state it was written in", () => {
  for (const state of STATES) assert.match(meaningOfUndeliverable(state), new RegExp(`\\b${state}\\b`));
});

test("A32 an undeliverable message is said to be one no session of the member was in reach to read for the board's bound", () => {
  for (const state of STATES) assert.match(meaningOfUndeliverable(state), /^No session of the member was in reach to read this message for the board's bound/);
  for (const state of STATES) assert.doesNotMatch(meaningOfUndeliverable(state), /could be handed/);
});

test('A32 an undeliverable message is said to wait on the board unread for the member\'s next session that may read it, without being sent again', () => {
  for (const state of STATES) {
    assert.match(meaningOfUndeliverable(state), /stays on the board unread/);
    assert.match(meaningOfUndeliverable(state), /next session or run that may read it, without being sent again/);
  }
});

test('an undeliverable message is said to be one a session it was handed may still hold and read later, as a session whose user took back the turn it came in does', () => {
  for (const state of STATES) assert.match(meaningOfUndeliverable(state), /a session it was handed may still hold it and read it later/);
});

test('A32 an undeliverable message is said to be a second message where posted again, and the same message where posted with the same --id', () => {
  for (const state of STATES) {
    assert.match(meaningOfUndeliverable(state), /posting it again makes a second message the member will read as well/);
    assert.match(meaningOfUndeliverable(state), /with the same --id is the same message and changes nothing/);
  }
});

test('A32 an undeliverable message is said to have been read after all where a read is recorded later', () => {
  for (const state of STATES) assert.match(meaningOfUndeliverable(state), /a read recorded later means it was read after all/);
});

test('A32 each state says what it means for a message posted to the member, and that it need not be posted again', () => {
  const told = {
    working: [/in a turn/, /where its receiver is attached/, /otherwise waits on the board unread for the member's next session or run/],
    listening: [/receiver of the member's is attached/, /attached, or its heartbeat is live/, /when it next looks for its messages/],
    deaf: [/no receiver attached/, /not in a turn/, /waits on the board unread until the member's next session or run/],
    offline: [/harness has ended/, /waits on the board unread until the member's next session or run/],
  };
  for (const state of STATES) {
    for (const part of told[state]) assert.match(meaningOfState(state), part, state);
    assert.match(meaningOfState(state), /need not be posted again/, state);
  }
  assert.equal(new Set(STATES.map(meaningOfState)).size, STATES.length);
});

test('A32 being in a turn is not said to deliver a message, as a member can be working with no receiver attached', () => {
  assert.doesNotMatch(meaningOfState('working'), /reaches (that|the) session(?! where)/);
  assert.doesNotMatch(meaningOfState('working'), /without anything more/);
});

test("A32 no state's meaning promises a message to a session's next turn, which not every harness hands one", () => {
  for (const state of STATES) assert.doesNotMatch(meaningOfState(state), /next turn/, state);
});

test("A52 a message's outcome is read, then returned, then undeliverable", () => {
  const outcomes = [
    [[], undefined], [['undeliverable'], 'undeliverable'], [['returned'], 'returned'], [['returned', 'undeliverable'], 'returned'],
    [['read'], 'read'], [['read', 'undeliverable'], 'read'], [['read', 'returned'], 'read'], [['read', 'returned', 'undeliverable'], 'read'],
  ];
  for (const [held, outcome] of outcomes) assert.equal(outcomeOf({ ...holding(...held), delivered: at, answered: at }), outcome, held.join(' and '));
});

test('A52 no outcome is recorded over itself or one that outranks it', () => {
  const recordable = (held) => OUTCOME_KINDS.filter((kind) => mayRecordOutcome(kind, holding('delivered', ...held)));
  assert.deepEqual(recordable([]), ['read', 'returned', 'undeliverable']);
  assert.deepEqual(recordable(['undeliverable']), ['read', 'returned']);
  assert.deepEqual(recordable(['returned']), ['read']);
  assert.deepEqual(recordable(['read']), []);
  assert.throws(() => mayRecordOutcome('delivered', {}), RangeError);
});

test('a message is unread until it is read or returned, and an undeliverable one is unread', () => {
  const heldAndUnread = [[[], true], [['delivered', 'answered'], true], [['undeliverable'], true], [['read'], false], [['returned'], false], [['returned', 'undeliverable'], false]];
  for (const [held, unread] of heldAndUnread) assert.equal(isUnread(holding(...held)), unread, held.join(' and '));
});

test('a post its own recipient recorded is settled as it is recorded, and one posted to it by another is not, whoever that is', () => {
  const given = { id: m1, from: builder, to: critic, text: 'typed to the critic', at: '2026-11-27T10:00:00.000Z', threadOf: noThreads };
  assert.equal(isSettledAsRecorded(newPost({ ...given, verifiedBy: 'recorded', recordedBy: critic })), true);
  assert.deepEqual([first, reply].map(isSettledAsRecorded), [false, false]);
});
