import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { decideRequest, isDeferred, isSettled, namesToDecide } from '../src/local/forwarder.mjs';
import { acknowledgeRequest, parseRequestFileName, postRequest, readRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { outcomeOf } from '../src/outcomes.mjs';
import { newPost, newFact } from '../src/records.mjs';
import { recordOf } from './support/values/record-lookup.mjs';
import { grantsFrom, grantsFromTables } from '../src/grants.mjs';
import { decideRequest as decideByTheRule } from '../src/forwarder/decisions.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal, isOfOneMessage } from '../src/refusal.mjs';

const [builder, critic, lead] = ['run/builder', 'run/critic', 'run/lead'].map((id) => MemberId.parse(id));
const grants = grantsFrom({
  members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] }, 'run/lead': {} },
});
const now = '2026-11-27T10:00:00.000Z';
const earlier = '2026-11-27T09:00:00.000Z';
const [P1, P2, P3] = ['01JDQ0000000000000000000P1', '01JDQ0000000000000000000P2', '01JDQ0000000000000000000P3'].map((text) => BoardId.parse(text));
const [A1, A2] = ['01JDQ0000000000000000000A1', '01JDQ0000000000000000000A2'].map((text) => BoardId.parse(text));
const UID = 501;
const postName = (id) => requestFileName({ message: id });
const readName = (about, attempt = A1) => requestFileName({ message: about, fact: 'read', attempt });

const postText = (to, text, replyTo) => serialiseRequest(postRequest({ to, text, replyTo }));
const readText = () => serialiseRequest(readRequest());
const postEntry = (owner, id, text, uid = UID) => ({ owner, uid, name: postName(id), text });
const readEntry = (owner, about, uid = UID) => ({ owner, uid, name: readName(about), text: readText() });
const acknowledgeEntry = (owner, about, uid = UID) => ({ owner, uid, name: requestFileName({ message: about, fact: 'acknowledged', attempt: A1 }), text: serialiseRequest(acknowledgeRequest()) });

const decide = (record, entry, { given = grants, userIds = new Map() } = {}) => decideRequest({ record, grants: given, userIds, entry, now });
const refusedWith = (decision) => (decision.outcome === 'refused' ? decision.refusal.code : `not refused but ${decision.outcome}`);

const logged = newPost({ id: P1, from: builder, to: critic, text: 'first', verifiedBy: 'grants-alone', at: earlier, threadOf: () => undefined });
const loggedDelivered = newFact({ fact: 'delivered', about: P1, by: builder, at: earlier });
const loggedRead = newFact({ fact: 'read', about: P1, by: critic, at: earlier });
const withLoggedPost = () => recordOf([logged, loggedDelivered]);

test('a granted post is recorded with its delivered fact, from its outbox owner, under the id its file names', () => {
  const decided = decide(withLoggedPost(), postEntry(builder, P2, postText(critic, 'second')));
  assert.equal(decided.outcome, 'recorded');
  const [post, delivered] = decided.records;
  assert.deepEqual([post.kind, post.id.toString(), post.from.toString(), post.to.toString(), post.text, post.thread.toString(), post.at], ['post', P2.toString(), 'run/builder', 'run/critic', 'second', P2.toString(), now]);
  assert.deepEqual([delivered.id, delivered.fact, delivered.about.toString(), delivered.by.toString(), delivered.at], [P2.factId('delivered'), 'delivered', P2.toString(), 'run/builder', now]);
  assert.equal(decided.records.length, 2);
});

test('a request whose outcome the record already holds, a fact or this attempt\'s refusal, is settled and records nothing', () => {
  assert.deepEqual(decide(withLoggedPost(), postEntry(builder, P1, postText(critic, 'first'))), { outcome: 'settled' });
  assert.deepEqual(decide(recordOf([logged, loggedDelivered, loggedRead]), readEntry(critic, P1)), { outcome: 'settled' });
  const refused = [{ owner: builder, name: postName(P2), refusal: new BoardRefusal('not-granted', 'earlier') }];
  assert.deepEqual(decide(recordOf([], refused), postEntry(builder, P2, postText(critic, 'again'))), { outcome: 'settled' });
});

test('the refusal of one attempt at a read leaves a later attempt to be decided', () => {
  const refused = [{ owner: critic, name: readName(P1, A1), refusal: new BoardRefusal('bad-grants', 'earlier') }];
  const record = recordOf([logged, loggedDelivered], refused);
  assert.deepEqual(decide(record, { ...readEntry(critic, P1), name: readName(P1, A1) }), { outcome: 'settled' });
  assert.equal(decide(record, { ...readEntry(critic, P1), name: readName(P1, A2) }).outcome, 'recorded');
});

const settled = (record, owner, name) => {
  const asked = parseRequestFileName(name);
  return isSettled({ post: record.post(asked.message), facts: record.facts(asked.message) }, owner, asked);
};

test("a post is settled once its delivered fact is recorded, and only for its sender's outbox", () => {
  assert.equal(settled(withLoggedPost(), builder, postName(P1)), true);
  assert.equal(settled(recordOf([logged]), builder, postName(P1)), false);
  assert.equal(settled(withLoggedPost(), critic, postName(P1)), false);
  assert.equal(settled(recordOf([]), builder, postName(P1)), false);
});

test("any attempt at a read is settled once the record holds the message's read, for its recipient alone", () => {
  const record = recordOf([logged, loggedDelivered, loggedRead]);
  assert.equal(settled(record, critic, readName(P1, A1)), true);
  assert.equal(settled(record, critic, readName(P1, A2)), true);
  assert.equal(settled(record, builder, readName(P1)), false);
  assert.equal(settled(withLoggedPost(), critic, readName(P1)), false);
});

test('a post to a member its grants do not let it address is refused as not-granted', () => {
  const decided = decide(recordOf([]), postEntry(lead, P2, postText(critic, 'x')));
  assert.deepEqual([refusedWith(decided), decided.refusal.message], ['not-granted', 'run/lead may not post to run/critic']);
});

/** The grants above with the critic retired to the lead, and allowed to record what the builder says to it. */
const criticRetired = grantsFrom({
  members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], record: ['run/builder'], retiredTo: 'run/lead' }, 'run/lead': {} },
});

test('A51 a post to a retired member is refused retired, naming its successor', () => {
  const decided = decide(recordOf([]), postEntry(builder, P2, postText(critic, 'x')), { given: criticRetired });
  assert.deepEqual([refusedWith(decided), decided.refusal?.message], ['retired', 'run/critic is retired and takes no posts; run/lead takes the place of run/critic: any other member writes to run/lead instead, which takes a grant to address it']);
});

test('A51 a post to a retired member is refused retired though it names a thread the board does not hold and a file not copied to the board', () => {
  const text = serialiseRequest(postRequest({ to: critic, text: 'x', thread: P3, attachments: ['/elsewhere/plan.md'] }));
  assert.deepEqual([grants, criticRetired].map((given) => refusedWith(decide(recordOf([]), postEntry(builder, P2, text), { given })) === 'retired'), [false, true]);
});

test('A51 a sender that may not address a retired member is refused not-granted, and told nothing of the retirement', () => {
  const strangers = grantsFrom({ members: { 'run/builder': {}, 'run/critic': { retiredTo: 'run/lead' }, 'run/lead': {} } });
  const decided = decide(recordOf([]), postEntry(builder, P2, postText(critic, 'x')), { given: strangers });
  assert.deepEqual([refusedWith(decided), decided.refusal.message], ['not-granted', 'run/builder may not post to run/critic']);
});

test('A51 a recorded post asked for again after its recipient was retired is settled', () => {
  assert.deepEqual(decide(withLoggedPost(), postEntry(builder, P1, postText(critic, 'first')), { given: criticRetired }), { outcome: 'settled' });
});

test('A51 a recorded post whose text cannot be read is told so when asked for again, its recipient retired or not', () => {
  const damaged = unreadable(withLoggedPost(), { from: builder, to: critic });
  for (const given of [grants, criticRetired]) {
    const decided = decide(damaged, postEntry(builder, P1, postText(critic, 'first')), { given });
    assert.deepEqual([refusedWith(decided), decided.refusal.message], ['bad-record', 'the record cannot be read']);
  }
});

test('a reply to a retired member is refused, and records nothing about its parent', () => {
  const fromCritic = newPost({ id: P1, from: critic, to: builder, text: 'first', verifiedBy: 'grants-alone', at: earlier, threadOf: () => undefined });
  const decided = decide(recordOf([fromCritic, newFact({ fact: 'delivered', about: P1, by: critic, at: earlier })]), postEntry(builder, P2, postText(critic, 're', P1)), { given: criticRetired });
  assert.deepEqual([refusedWith(decided), decided.records], ['retired', undefined]);
});

test("a retired member's own post and read, and what it records from its owner, are decided as any member's", () => {
  const recordedFacts = (entry) => decide(withLoggedPost(), entry, { given: criticRetired }).records?.map((record) => record.fact ?? `${record.from} to ${record.to}`);
  const saidToIt = serialiseRequest(postRequest({ to: critic, text: 'typed', recordFrom: builder }));
  assert.deepEqual(recordedFacts(postEntry(critic, P2, postText(builder, 'still here'))), ['run/critic to run/builder', 'delivered']);
  assert.deepEqual(recordedFacts(readEntry(critic, P1)), ['read']);
  assert.deepEqual(recordedFacts(postEntry(critic, P2, saidToIt)), ['run/builder to run/critic', 'delivered', 'read']);
});

test('a post from a member the tables do not define is refused as not-granted', () => {
  assert.equal(refusedWith(decide(recordOf([]), postEntry(MemberId.parse('run/stranger'), P2, postText(critic, 'x')))), 'not-granted');
});

test('a read is refused as of the one message where the message was sent to someone else, and not where the grants do not define its reader', () => {
  for (const [reader, ofTheMessage] of [[builder, true], [MemberId.parse('run/stranger'), false]]) {
    const decided = decide(withLoggedPost(), readEntry(reader, P1));
    assert.deepEqual([refusedWith(decided), isOfOneMessage(decided.refusal)], ['not-granted', ofTheMessage], reader.toString());
  }
});

/** The board's record `held`, whose post P1 and its facts cannot be read, and which says it is between `between`. */
const unreadable = (held, between) => {
  const damaged = new BoardRefusal('bad-record', 'the record cannot be read');
  const refusing = (lookUp) => (id) => { if (id.equals(P1)) throw damaged; return lookUp(id); };
  return { ...held, post: refusing(held.post), facts: refusing(held.facts), addressed: (id) => (id.equals(P1) ? { ...between, acknowledged: false } : held.addressed(id)) };
};
const told = (decision) => (decision.outcome === 'refused' ? [decision.refusal.code, decision.refusal.message, isOfOneMessage(decision.refusal)] : decision.outcome);

test('a member is told the same of a message it may not read whether the board can read its record, cannot, or cannot say who it is between, and the damage only of one it may read', () => {
  const asksOf = (member) => [postEntry(member, P2, postText(critic, 'a reply', P1)), postEntry(member, P1, postText(critic, 'again')), readEntry(member, P1)];
  const elsewhere = { members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/lead'] }, 'run/lead': { address: ['run/critic'], read: ['run/critic'] } } };
  const given = grantsFrom(elsewhere);
  const between = { from: critic, to: lead };
  const post = newPost({ id: P1, ...between, text: 'first', verifiedBy: 'grants-alone', at: earlier, threadOf: () => undefined });
  const intact = recordOf([post, newFact({ fact: 'delivered', about: P1, by: critic, at: earlier })]);
  const answers = (record, member) => asksOf(member).map((entry) => told(decide(record, entry, { given })));
  const toldOfIntact = answers(intact, builder);
  assert.deepEqual(toldOfIntact.map(([code]) => code), ['unknown-parent', 'id-reused', 'unknown-message']);
  for (const who of [between, { from: undefined, to: undefined }]) assert.deepEqual(answers(unreadable(intact, who), builder), toldOfIntact);
  assert.deepEqual(answers(unreadable(intact, between), lead).map(([code]) => code), ['bad-record', 'id-reused', 'bad-record']);
});

test('a request of a member the grants do not define is refused for the member, where the record of what it asks about cannot be read either', () => {
  const stranger = MemberId.parse('run/stranger');
  const decided = decide(unreadable(withLoggedPost(), { from: stranger, to: stranger }), readEntry(stranger, P1));
  assert.deepEqual(told(decided), ['not-granted', 'run/stranger is not a member the grants define', false]);
});

for (const [name, entry, code] of [
  ['a post claiming another sender', postEntry(builder, P2, JSON.stringify({ kind: 'post', from: 'run/critic', to: 'run/builder', text: 'as the critic' })), 'bad-record'],
  ['a post over the size limit', postEntry(builder, P2, JSON.stringify({ kind: 'post', to: 'run/critic', text: 'a'.repeat(1024 * 1024 + 1) })), 'too-large'],
  ['an entry whose name is not a record id', { owner: builder, uid: UID, name: 'notes.json', text: postText(critic, 'x') }, 'bad-record'],
  ['a read under the name of a post', { owner: critic, uid: UID, name: postName(P2), text: readText() }, 'bad-record'],
  ['a read named without an attempt', { owner: critic, uid: UID, name: `${P1.factId('read')}.json`, text: readText() }, 'bad-record'],
  ['a request for a delivered fact', { owner: builder, uid: UID, name: requestFileName({ message: P1, fact: 'delivered', attempt: A1 }), text: readText() }, 'bad-record'],
]) {
  test(`${name} is refused as ${code}`, () => {
    assert.equal(refusedWith(decide(withLoggedPost(), entry)), code);
  });
}

test('a post under an id another member already recorded is refused as id-reused', () => {
  assert.equal(refusedWith(decide(withLoggedPost(), postEntry(critic, P1, postText(builder, 'mine')))), 'id-reused');
});

for (const [what, text] of [['another text', postText(critic, 'different')], ['another recipient', postText(builder, 'first')], ['another parent', postText(critic, 'first', P2)]]) {
  test(`a request for a post the board already holds, from its sender, with ${what}, is refused as id-reused, not settled`, () => {
    assert.equal(refusedWith(decide(withLoggedPost(), postEntry(builder, P1, text))), 'id-reused');
  });
}

test('a request for a post the board already holds, from its sender, with the same text, is settled', () => {
  assert.deepEqual(decide(withLoggedPost(), postEntry(builder, P1, postText(critic, 'first'))), { outcome: 'settled' });
});

test("a reply carries its parent's thread, through a chain of replies", () => {
  const reply = decide(withLoggedPost(), postEntry(critic, P2, postText(builder, 're', P1))).records[0];
  assert.ok(reply.thread.equals(P1));
  const deeper = decide(recordOf([logged, loggedDelivered, reply]), postEntry(builder, P3, postText(critic, 're: re', P2))).records[0];
  assert.ok(deeper.thread.equals(P1));
});

test("a reply's decision records its parent answered by it, and a later reply records no second answered", () => {
  const first = decide(withLoggedPost(), postEntry(critic, P2, postText(builder, 're', P1)));
  const answered = first.records.filter((record) => record.kind === 'fact' && record.fact === 'answered');
  assert.deepEqual(answered.map(({ about, by, at }) => [about.toString(), by.toString(), at]), [[P1.toString(), critic.toString(), now]]);
  const second = decide(recordOf([logged, loggedDelivered, ...first.records]), postEntry(critic, P3, postText(builder, 're again', P1)));
  assert.deepEqual(second.records.filter((record) => record.kind === 'fact' && record.fact === 'answered'), []);
  assert.deepEqual(decide(withLoggedPost(), postEntry(critic, P2, postText(builder, 'not a reply'))).records.filter((record) => record.fact === 'answered'), []);
});

/** The facts a decision records about the message `about`, each as its kind, member and time. */
const factsAbout = (decision, about) => decision.records.filter((record) => record.kind === 'fact' && record.about.equals(about)).map(({ fact, by, at }) => [fact, by.toString(), at]);

test("a reply by the recipient of the message it answers records that message read by the recipient, in the reply's own decision", () => {
  const replied = decide(withLoggedPost(), postEntry(critic, P2, postText(builder, 're', P1)));
  assert.deepEqual(factsAbout(replied, P1), [['answered', critic.toString(), now], ['read', critic.toString(), now]]);
});

test("a reply by the message's sender, or by a member that may read it and was not sent it, records no read of it", () => {
  const byTheSender = decide(withLoggedPost(), postEntry(builder, P2, postText(critic, 'and another thing', P1)));
  assert.deepEqual(factsAbout(byTheSender, P1), [['answered', builder.toString(), now]]);
  const reader = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] }, 'run/lead': { address: ['run/builder'], read: ['run/builder'] } } });
  const byAReader = decide(withLoggedPost(), postEntry(lead, P2, postText(builder, 'seen it', P1)), { given: reader });
  assert.deepEqual(factsAbout(byAReader, P1), [['answered', lead.toString(), now]]);
});

test("A56 a reply by a member that may read the inbox of the message's recipient, and nothing its sender sent, records it answered and not read", () => {
  const coordinator = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {}, 'run/lead': { address: ['run/builder'], inbox: ['run/critic'] } } });
  const replied = decide(withLoggedPost(), postEntry(lead, P2, postText(builder, 'the critic is away', P1)), { given: coordinator });
  assert.deepEqual(factsAbout(replied, P1), [['answered', lead.toString(), now]]);
});

test('a reply by the recipient to a message already read records no second read, and a second reply records nothing more about it', () => {
  assert.deepEqual(factsAbout(decide(recordOf([logged, loggedDelivered, loggedRead]), postEntry(critic, P2, postText(builder, 're', P1))), P1), [['answered', critic.toString(), now]]);
  const first = decide(withLoggedPost(), postEntry(critic, P2, postText(builder, 're', P1)));
  const second = decide(recordOf([logged, loggedDelivered, ...first.records]), postEntry(critic, P3, postText(builder, 're again', P1)));
  assert.deepEqual(factsAbout(second, P1), []);
});

test("a reply by the recipient to a message held undeliverable records it read beside that fact, so the message's outcome is its read", () => {
  const undeliverable = newFact({ fact: 'undeliverable', about: P1, by: critic, at: earlier, state: 'listening' });
  const replied = decide(recordOf([logged, loggedDelivered, undeliverable]), postEntry(critic, P2, postText(builder, 're', P1)));
  assert.deepEqual(factsAbout(replied, P1), [['answered', critic.toString(), now], ['read', critic.toString(), now]]);
  const after = recordOf([logged, loggedDelivered, undeliverable, ...replied.records]);
  assert.deepEqual([Object.keys(after.facts(P1)).sort(), outcomeOf(after.facts(P1))], [['answered', 'delivered', 'read', 'undeliverable'], 'read']);
});

test("a reply to a message whose recipient the record cannot say records it answered and not read, where the replier may read its sender's traffic", () => {
  const reader = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], read: ['run/builder'] }, 'run/lead': {} } });
  const recipientUnsaid = { ...withLoggedPost(), addressed: (id) => (id.equals(P1) ? { from: builder, acknowledged: false } : withLoggedPost().addressed(id)) };
  const replied = decide(recipientUnsaid, postEntry(critic, P2, postText(builder, 're', P1)), { given: reader });
  assert.deepEqual(factsAbout(replied, P1), [['answered', critic.toString(), now]]);
});

test("the recipient's read request decided after its reply is settled, recording nothing", () => {
  const replied = decide(withLoggedPost(), postEntry(critic, P2, postText(builder, 're', P1)));
  assert.deepEqual(decide(recordOf([logged, loggedDelivered, ...replied.records]), readEntry(critic, P1)), { outcome: 'settled' });
});

test('a reply to a post the board does not hold is refused as unknown-parent', () => {
  assert.equal(refusedWith(decide(recordOf([]), postEntry(critic, P2, postText(builder, 're', P1)))), 'unknown-parent');
});

test('a reply to a post its sender may not read is refused exactly as one to a post the board does not hold', () => {
  const leadAddressesCritic = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {}, 'run/lead': { address: ['run/critic'] } } });
  const replyBy = (parent) => decide(withLoggedPost(), postEntry(lead, P2, postText(critic, 're', parent)), { given: leadAddressesCritic });
  const why = (decided, parent) => decided.refusal?.message.replaceAll(parent.toString(), '<id>');
  assert.deepEqual([refusedWith(replyBy(P1)), why(replyBy(P1), P1)], [refusedWith(replyBy(P3)), why(replyBy(P3), P3)]);
  assert.equal(refusedWith(replyBy(P1)), 'unknown-parent');
});

test("a request from a member only a refused table defines is refused as not-granted, naming that table, while every other member's is decided", () => {
  const withRefusedLead = grantsFromTables([
    { name: 'team.json', text: JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] } } }) },
    { name: 'lead.json', text: JSON.stringify({ members: { 'run/lead': { address: ['run/critic'], write: [] } } }) },
  ]);
  for (const entry of [postEntry(lead, P2, postText(critic, 'x')), readEntry(lead, P1)]) {
    const decided = decide(withLoggedPost(), entry, { given: withRefusedLead });
    assert.equal(refusedWith(decided), 'not-granted');
    assert.match(decided.refusal.message, /lead\.json/);
  }
  assert.deepEqual(decide(withLoggedPost(), acknowledgeEntry(lead, P1), { given: withRefusedLead }), { outcome: 'deferred' });
  assert.equal(decide(withLoggedPost(), postEntry(builder, P2, postText(critic, 'x')), { given: withRefusedLead }).outcome, 'recorded');
});

test("a request is refused under no grants a table of which could not be read, as that table may be what allows it, and one the other tables allow is recorded", () => {
  const team = { name: 'team.json', text: JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }) };
  const cut = grantsFromTables([team, { name: 'lead.json', text: '{ "members": { "run/lead": { "addr' }]);
  const outcomeOfPost = (from, to) => decideByTheRule({ record: withLoggedPost(), grants: cut, entry: postEntry(from, P2, postText(to, 'x')), origin: { verifiedBy: 'credential' }, now }).outcome;
  assert.deepEqual([outcomeOfPost(lead, critic), outcomeOfPost(critic, builder), outcomeOfPost(builder, critic)], ['deferred', 'deferred', 'recorded']);
  assert.equal(decide(withLoggedPost(), postEntry(builder, P2, 'not a request'), { given: cut }).outcome, 'refused', 'no grants make a request of it');
});

test("the recipient's read is recorded by the recipient under the message's read id", () => {
  const decided = decide(withLoggedPost(), readEntry(critic, P1));
  assert.deepEqual(decided.records.map(({ id, fact, about, by, at }) => [id, fact, about.toString(), by.toString(), at]), [[P1.factId('read'), 'read', P1.toString(), 'run/critic', now]]);
});

test("A52 the recipient's read of a returned message is recorded beside the return, and is the message's outcome", () => {
  const returned = newFact({ fact: 'returned', about: P1, by: critic, at: earlier, successor: lead });
  const decided = decide(recordOf([logged, loggedDelivered, returned]), readEntry(critic, P1), { given: criticRetired });
  assert.deepEqual(decided.records?.map(({ fact }) => fact), ['read']);
  const { facts } = recordOf([logged, loggedDelivered, returned, ...decided.records]);
  assert.deepEqual([Object.keys(facts(P1)).sort(), outcomeOf(facts(P1))], [['delivered', 'read', 'returned'], 'read']);
});

test('a read by a member that may read the message and was not sent it is refused as not-granted, and of a message the board does not hold as unknown-message', () => {
  assert.equal(refusedWith(decide(withLoggedPost(), readEntry(builder, P1))), 'not-granted');
  assert.equal(refusedWith(decide(withLoggedPost(), readEntry(critic, P2))), 'unknown-message');
});

test('a read by a member that may not read the message is refused exactly as one of an id the board does not hold, and its acknowledgement waits as one would', () => {
  const answerWithoutId = (decided, id) => JSON.stringify({ ...decided, name: undefined, code: decided.refusal?.code, why: decided.refusal?.message }).replaceAll(id.toString(), '<id>');
  for (const [entryOf, outcome] of [[readEntry, 'refused'], [acknowledgeEntry, 'deferred']]) {
    const unreadable = decide(withLoggedPost(), entryOf(lead, P1));
    assert.equal(answerWithoutId(unreadable, P1), answerWithoutId(decide(withLoggedPost(), entryOf(lead, P2)), P2));
    assert.equal(unreadable.outcome, outcome);
  }
  assert.equal(refusedWith(decide(withLoggedPost(), readEntry(lead, P1))), 'unknown-message');
});

const withUsers = grantsFrom({ members: { 'run/builder': { address: ['run/critic'], user: 'alice' }, 'run/critic': { address: ['run/builder'] } } });

test("a member whose entry names a user is heard only from an outbox that user owns, and its post records the sender as verified by that user", () => {
  const userIds = new Map([['alice', UID]]);
  const heard = decide(recordOf([]), postEntry(builder, P2, postText(critic, 'mine')), { given: withUsers, userIds });
  assert.equal(heard.outcome, 'recorded');
  assert.equal(heard.records[0].verifiedBy, 'os-user');
  const taken = decide(recordOf([]), postEntry(builder, P2, postText(critic, 'not mine'), UID + 1), { given: withUsers, userIds });
  assert.equal(refusedWith(taken), 'not-granted');
  assert.match(taken.refusal.message, /alice/);
});

test('a member whose entry names no user is heard from an outbox of any owner, and its post records the sender as taken on the grants alone', () => {
  const heard = decide(withLoggedPost(), postEntry(critic, P2, postText(builder, 'x'), UID + 7), { given: withUsers, userIds: new Map([['alice', UID]]) });
  assert.equal(heard.outcome, 'recorded');
  assert.equal(heard.records[0].verifiedBy, 'grants-alone');
});

test("a member whose entry names a user another member's entry also names is taken on the grants alone, since that user's processes may post as either", () => {
  const shared = grantsFrom({ members: { 'run/builder': { address: ['run/critic'], user: 'alice' }, 'run/critic': { address: ['run/builder'], user: 'alice' } } });
  const heard = decide(recordOf([]), postEntry(builder, P2, postText(critic, 'mine')), { given: shared, userIds: new Map([['alice', UID]]) });
  assert.equal(heard.outcome, 'recorded');
  assert.equal(heard.records[0].verifiedBy, 'grants-alone');
});

test("the board's one rule records with a post what its adapter verified the sender by, as a NATS forwarder gives the credential", () => {
  const heard = decideByTheRule({ record: recordOf([]), grants, entry: postEntry(builder, P2, postText(critic, 'x')), origin: { verifiedBy: 'credential' }, now });
  assert.equal(heard.records[0].verifiedBy, 'credential');
  const refusal = new BoardRefusal('not-granted', 'not its outbox');
  assert.deepEqual(decideByTheRule({ record: recordOf([]), grants, entry: postEntry(builder, P2, postText(critic, 'x')), origin: { refusal }, now }).refusal, refusal);
});

test('a user the forwarder could not find is refused as bad-grants', () => {
  assert.equal(refusedWith(decide(recordOf([]), postEntry(builder, P2, postText(critic, 'x')), { given: withUsers })), 'bad-grants');
});

test("the recipient's acknowledgement is decided as the post's acknowledgement, and once the record holds it the request is settled", () => {
  const decided = decide(withLoggedPost(), acknowledgeEntry(critic, P1));
  assert.deepEqual([decided.outcome, decided.id?.toString()], ['acknowledged', P1.toString()]);
  assert.deepEqual(decide(recordOf([logged, loggedDelivered], [], [P1]), acknowledgeEntry(critic, P1)), { outcome: 'settled' });
});

const deferred = { outcome: 'deferred' };

test('an acknowledgement is never refused, since no one waits to hear of it: whatever would refuse it leaves it waiting for a later pass', () => {
  const critics = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], user: 'alice' } } });
  const userIds = new Map([['alice', UID]]);
  const waiting = {
    'by a member the message was not sent to': decide(withLoggedPost(), acknowledgeEntry(builder, P1)),
    'of a message the board does not hold': decide(withLoggedPost(), acknowledgeEntry(critic, P2)),
    'from an outbox another user owns': decide(withLoggedPost(), acknowledgeEntry(critic, P1, UID + 1), { given: critics, userIds }),
    'by a member whose named user the machine does not have': decide(withLoggedPost(), acknowledgeEntry(critic, P1), { given: critics }),
  };
  for (const [cause, decision] of Object.entries(waiting)) assert.deepEqual(decision, deferred, cause);
});

test('whether a request is deferred is judged without a time, and is deferred exactly where its decision is', () => {
  const critics = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], user: 'alice' } } });
  const userIds = new Map([['alice', UID]]);
  const cases = {
    'an acknowledgement by a member the message was not sent to': [withLoggedPost(), acknowledgeEntry(builder, P1), {}, true],
    'an acknowledgement of a message the board does not hold': [withLoggedPost(), acknowledgeEntry(critic, P2), {}, true],
    'an acknowledgement from an outbox another user owns': [withLoggedPost(), acknowledgeEntry(critic, P1, UID + 1), { given: critics, userIds }, true],
    'an acknowledgement its recipient makes': [withLoggedPost(), acknowledgeEntry(critic, P1), {}, false],
    'an acknowledgement the record holds': [recordOf([logged, loggedDelivered], [], [P1]), acknowledgeEntry(critic, P1), {}, false],
    'an acknowledgement from a non-recipient whose refusal the record holds': [recordOf([logged, loggedDelivered], [{ owner: builder, name: acknowledgeEntry(builder, P1).name, refusal: new BoardRefusal('not-granted', 'not the recipient') }]), acknowledgeEntry(builder, P1), {}, false],
    'a read by a member the message was not sent to': [withLoggedPost(), readEntry(builder, P1), {}, false],
    'a post its sender may make': [withLoggedPost(), postEntry(builder, P2, postText(critic, 'x')), {}, false],
  };
  for (const [what, [record, entry, { given = grants, userIds: ids = new Map() }, expected]] of Object.entries(cases)) {
    assert.equal(isDeferred({ record, grants: given, userIds: ids, entry }), expected, what);
    assert.equal(decideRequest({ record, grants: given, userIds: ids, entry, now }).outcome === 'deferred', expected, what);
  }
});

test("a member's acknowledgement is decided only from an outbox its named user owns", () => {
  const critics = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], user: 'alice' } } });
  const userIds = new Map([['alice', UID]]);
  assert.equal(decide(withLoggedPost(), acknowledgeEntry(critic, P1), { given: critics, userIds }).outcome, 'acknowledged');
  assert.equal(decide(withLoggedPost(), acknowledgeEntry(critic, P1, UID + 1), { given: critics, userIds }).outcome, 'deferred');
});

test("a pass decides every request in an outbox that is its member's, and from one that is not only those whose writer waits to hear the refusal", () => {
  const critics = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], user: 'alice' } } });
  const names = [postName(P2), readName(P1), acknowledgeEntry(critic, P1).name, 'notes.json'];
  const decided = (given, userIds, uid) => namesToDecide({ grants: given, userIds, owner: critic, uid, names });
  assert.deepEqual(decided(critics, new Map([['alice', UID]]), UID), names);
  const awaitedOnly = [postName(P2), readName(P1), 'notes.json'];
  assert.deepEqual(decided(critics, new Map([['alice', UID]]), UID + 1), awaitedOnly, 'an outbox another user owns');
  assert.deepEqual(decided(critics, new Map(), UID), awaitedOnly, 'a named user the machine does not have');
});

test('a read and an acknowledgement are their file names, so they are decided without the text of their files', () => {
  const nameOnly = ({ text, ...entry }) => entry;
  assert.equal(decide(withLoggedPost(), nameOnly(readEntry(critic, P1))).outcome, 'recorded');
  assert.equal(decide(withLoggedPost(), nameOnly(acknowledgeEntry(critic, P1))).outcome, 'acknowledged');
  assert.equal(decide(withLoggedPost(), { ...readEntry(critic, P1), text: 'not a request' }).outcome, 'recorded');
});

test('a request whose file could not be taken is refused as bad-record, saying why, or deferred where no one waits on it', () => {
  const untaken = ({ text, ...entry }) => ({ ...entry, unreadable: 'it is not a regular file its member owns' });
  const refused = decide(withLoggedPost(), untaken(postEntry(builder, P2, postText(critic, 'x'))));
  assert.deepEqual([refusedWith(refused), /regular file/.test(refused.refusal.message)], ['bad-record', true]);
  assert.equal(refusedWith(decide(withLoggedPost(), untaken(readEntry(critic, P1)))), 'bad-record');
  assert.deepEqual(decide(withLoggedPost(), untaken(acknowledgeEntry(critic, P1))), { outcome: 'deferred' });
});
