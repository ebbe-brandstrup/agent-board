import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { decideRequest, idsDecisionReads, isDecided } from '../src/forwarder/decisions.mjs';
import { fileRequest, finishRequest, placeRequest, postRequest, reopenRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { currentThread } from '../src/threads.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { recordOf } from './support/values/record-lookup.mjs';

const [owner, agent, successor, other] = ['owner', 'run/agent', 'run/successor', 'run/other'].map((id) => MemberId.parse(id));
const grants = grantsFrom({
  members: {
    owner: { address: ['run/agent', 'run/successor', 'run/other'], project: undefined },
    'run/agent': { address: ['owner', 'run/other'], record: ['owner'], project: 'agent-board', effort: 'owner-threads' },
    'run/successor': { address: ['owner'], record: ['owner'], effort: 'another' },
    'run/other': { address: ['run/agent', 'run/successor'] },
  },
});
const [earlier, now] = ['2026-12-20T09:00:00.000Z', '2026-12-20T10:00:00.000Z'];
const id = (letter) => BoardId.parse(`01JDQ0000000000000000000${letter}0`);
const [A, B, C, D, E] = ['A', 'B', 'C', 'D', 'E'].map(id);
let attempts = 0;
const attempt = () => BoardId.parse(`01JDQ1000000000000000${String(attempts += 1).padStart(5, '0')}`);

const held = (post, from, to, more = {}) => newPost({ id: post, from, to, text: 'x', verifiedBy: 'credential', at: earlier, threadOf: () => undefined, ...more });
const delivered = (post, by = owner) => newFact({ fact: 'delivered', about: post, by, at: earlier });
/** The owner's ask A and the agent's answer B to it, in the thread A. */
const ASK = [held(A, owner, agent), delivered(A), held(B, agent, owner, { thread: A }), delivered(B, agent)];
/** A thread between two members the owner's agents are not told of. */
const ELSEWHERE = [held(C, other, successor), delivered(C, other)];

const entry = (writer, name, request) => ({ owner: writer, name: requestFileName(name), text: serialiseRequest(request) });
const decide = (records, asked) => decideRequest({ record: recordOf(records), grants, entry: asked, origin: { verifiedBy: 'credential' }, now });
const post = (writer, message, request) => entry(writer, { message }, postRequest({ text: 'x', ...request }));
const file = (writer, message, thread, by = attempt()) => entry(writer, { message, fact: 'filed', attempt: by }, fileRequest({ thread }));
const place = (writer, thread, subject, by = attempt()) => entry(writer, { message: thread, fact: 'placed', attempt: by }, placeRequest(subject));
const finish = (writer, thread, by = attempt()) => entry(writer, { message: thread, fact: 'finished', attempt: by }, finishRequest());
const reopen = (writer, thread, by = attempt()) => entry(writer, { message: thread, fact: 'reopened', attempt: by }, reopenRequest());

const answer = ({ outcome, refusal }) => (outcome === 'refused' ? refusal.code : outcome);
const whyOf = (decision, thread) => decision.refusal.message.replaceAll(thread.toString(), '<id>');
const [firstRecord] = [(decision) => decision.records[0]];
const factsOf = ({ records }) => records.filter(({ kind }) => kind === 'fact').map(({ fact, about, by }) => [fact, about.toString(), by.toString()]);

test('A34: a post naming a thread joins it, and one naming none starts its own', () => {
  assert.equal(firstRecord(decide(ASK, post(owner, D, { to: agent, thread: A }))).thread.toString(), A.toString());
  assert.equal(firstRecord(decide(ASK, post(owner, D, { to: agent }))).thread.toString(), D.toString());
});

test("A34: a post is refused unknown-thread for a thread the board does not hold, and in the same words for one between two others and for a reply's id", () => {
  const into = (thread) => decide([...ASK, ...ELSEWHERE], post(agent, D, { to: owner, thread }));
  assert.deepEqual([E, C, B].map((thread) => [answer(into(thread)), whyOf(into(thread), thread)]), Array(3).fill(['unknown-thread', whyOf(into(E), E)]));
});

test('a replacement session may post to the owner on a thread it was handed, though its grants do not show it the first post', () => {
  assert.equal(firstRecord(decide(ASK, post(successor, D, { to: owner, thread: A }))).thread.toString(), A.toString());
});

test('a thread whose first post was filed into a thread of its own is one to post into, and stays one once that post moves on', () => {
  const headed = decide(ASK, file(owner, B, B)).records;
  const movedOn = decide([...ASK, ...headed], file(owner, B, A)).records;
  for (const records of [[...ASK, ...headed], [...ASK, ...headed, ...movedOn]]) assert.equal(answer(decide(records, post(owner, D, { to: agent, thread: B }))), 'recorded');
});

test('a reply naming no thread joins the one the message it answers is in now', () => {
  const moved = decide([...ASK, held(D, owner, agent), delivered(D)], file(owner, B, D)).records;
  assert.equal(firstRecord(decide([...ASK, held(D, owner, agent), ...moved], post(owner, E, { to: agent, replyTo: B }))).thread.toString(), D.toString());
});

test("a post carries its sender's fields and filing, and what the grants say it is for: its sender's project and effort, else its recipient's", () => {
  const given = { fields: { topic: 'naming', question: { source: 'decisions', id: '7' } }, filedBy: 'agent' };
  const [byAgent, byOwner] = [post(agent, D, { to: owner, ...given }), post(owner, D, { to: successor })].map((asked) => firstRecord(decide(ASK, asked)));
  assert.deepEqual([byAgent.fields, byAgent.filedBy, byAgent.project, byAgent.effort], [given.fields, 'agent', 'agent-board', 'owner-threads']);
  assert.deepEqual(['fields' in byOwner, 'filedBy' in byOwner, 'project' in byOwner, byOwner.effort], [false, false, false, 'another']);
});

test('A37: a member granted to record the owner posts what the owner said from the owner to itself, naming itself, delivered and read as it is recorded', () => {
  const decided = decide([], post(agent, D, { to: agent, recordFrom: owner }));
  const { from, to, verifiedBy, recordedBy } = firstRecord(decided);
  assert.deepEqual([from, to, verifiedBy, recordedBy].map(String), ['owner', 'run/agent', 'recorded', 'run/agent']);
  assert.deepEqual(factsOf(decided), [['delivered', D.toString(), 'run/agent'], ['read', D.toString(), 'run/agent']]);
});

test('A37: recording for a member the grants do not list, or to another member than the recorder, is refused not-granted', () => {
  for (const asked of [post(agent, D, { to: agent, recordFrom: other }), post(agent, D, { to: other, recordFrom: owner }), post(other, D, { to: other, recordFrom: owner })]) {
    assert.equal(answer(decide([], asked)), 'not-granted');
  }
});

test("a recorded post given again by its recorder is settled, and another member's post under its id is refused id-reused", () => {
  const asked = post(agent, D, { to: agent, recordFrom: owner });
  const { records } = decide([], asked);
  assert.equal(answer(decide(records, asked)), 'settled');
  assert.equal(isDecided(recordOf(records), asked), true);
  for (const again of [post(owner, D, { to: agent }), post(agent, D, { to: owner }), post(successor, D, { to: successor, recordFrom: owner })]) assert.equal(answer(decide(records, again)), 'id-reused');
});

test('a post again under its id is the same post only with the same thread, fields and filing', () => {
  const given = { to: owner, thread: A, fields: { topic: 'naming', step: '2' }, filedBy: 'agent' };
  const { records } = decide(ASK, post(agent, D, given));
  const again = (more) => answer(decide([...ASK, ...records], post(agent, D, { ...given, ...more })));
  assert.deepEqual([{}, { fields: { step: '2', topic: 'naming' } }].map(again), ['settled', 'settled']);
  assert.deepEqual([{ thread: B }, { thread: undefined }, { fields: { topic: 'other', step: '2' } }, { fields: undefined }, { filedBy: 'default' }, { filedBy: undefined }].map(again), Array(6).fill('id-reused'));
});

test('a reply given again without a thread is the same post, whichever thread it joined', () => {
  const asked = post(owner, D, { to: agent, replyTo: B });
  assert.equal(answer(decide([...ASK, ...decide(ASK, asked).records], asked)), 'settled');
});

test("A38: a move is a numbered fact under the request's own attempt, and the same request again is settled", () => {
  const [one, two] = [attempt(), attempt()];
  const first = decide(ASK, file(owner, B, B, one)).records;
  const second = decide([...ASK, ...first], file(owner, B, A, two)).records;
  assert.deepEqual([...first, ...second].map((fact) => [fact.id, fact.number, fact.fact, fact.about, fact.thread, fact.by, fact.at].map(String)), [
    [one, 1, 'filed', B, B, owner, now].map(String), [two, 2, 'filed', B, A, owner, now].map(String),
  ]);
  assert.equal(currentThread(ASK[2], [...first, ...second]).toString(), A.toString());
  assert.equal(answer(decide([...ASK, ...first, ...second], file(owner, B, B, one))), 'settled');
});

test('A38: a post is moved by its sender, by the member that recorded it, or by a recipient its sender may record, and by nobody else it is shown to', () => {
  const recorded = decide(ASK, post(agent, D, { to: agent, recordFrom: owner })).records;
  const records = [...ASK, ...recorded, held(E, other, agent), delivered(E, other)];
  assert.deepEqual([file(agent, B, B), file(owner, B, B), file(agent, D, A), file(owner, D, A)].map((asked) => answer(decide(records, asked))), Array(4).fill('recorded'));
  assert.deepEqual([file(agent, A, A), file(agent, E, E)].map((asked) => answer(decide(records, asked))), ['not-granted', 'not-granted']);
});

test('moving a post the member may not read is refused as moving one the board does not hold, and moving it to a thread that is not there, or not between its members, is unknown-thread', () => {
  const [hidden, absent] = [file(agent, C, C), file(agent, E, E)].map((asked) => decide([...ASK, ...ELSEWHERE], asked));
  assert.deepEqual([answer(hidden), whyOf(hidden, C)], [answer(absent), whyOf(absent, E)]);
  assert.equal(answer(absent), 'unknown-message');
  assert.deepEqual([C, E].map((thread) => answer(decide([...ASK, ...ELSEWHERE], file(owner, B, thread)))), ['unknown-thread', 'unknown-thread']);
});

test('A46: a member with a post in a thread places, finishes and reopens it, each a fact about its first post in one log', () => {
  const asks = [place(agent, A, { project: 'agent-board', effort: 'x' }), finish(owner, A), reopen(owner, A)];
  const log = asks.reduce((records, asked) => [...records, ...decide([...ASK, ...records], asked).records], []);
  assert.deepEqual(log.map(({ number, fact, by, project, effort }) => [number, fact, by.toString(), project, effort]), [
    [1, 'placed', 'run/agent', 'agent-board', 'x'], [2, 'finished', 'owner', undefined, undefined], [3, 'reopened', 'owner', undefined, undefined],
  ]);
  for (const fact of log) assert.equal(fact.about.toString(), A.toString());
});

test('A46: a member with no post in a thread is refused it as one the board does not hold', () => {
  for (const ask of [(thread) => place(successor, thread, { effort: 'x' }), (thread) => finish(successor, thread), (thread) => reopen(successor, thread)]) {
    const [there, absent] = [A, E].map((thread) => decide(ASK, ask(thread)));
    assert.deepEqual([answer(there), whyOf(there, A)], ['unknown-thread', whyOf(absent, E)]);
  }
});

test('a member whose post came into a thread after its first, posted there or filed there, may finish it', () => {
  const joined = decide(ASK, post(successor, D, { to: owner, thread: A })).records;
  assert.equal(answer(decide([...ASK, ...joined], finish(successor, A))), 'recorded');
  const filed = [held(D, successor, owner), delivered(D, successor)];
  assert.equal(answer(decide([...ASK, ...filed, ...decide([...ASK, ...filed], file(successor, D, A)).records], finish(successor, A))), 'recorded');
});

test("a request about a thread is settled for the member that made it alone, by its attempt's id", () => {
  const by = attempt();
  const { records } = decide(ASK, finish(owner, A, by));
  assert.deepEqual([finish(owner, A, by), finish(owner, A), finish(agent, A, by)].map((asked) => isDecided(recordOf([...ASK, ...records]), asked)), [true, false, false]);
});

test("a decision's reads, for a board that reads ahead of it, are its message, its parent and its thread, each once", () => {
  const reads = (asked) => idsDecisionReads(asked).map(String);
  assert.deepEqual(reads(post(agent, D, { to: owner, replyTo: B, thread: A })), [D, B, A].map(String));
  assert.deepEqual([reads(file(owner, B, A)), reads(file(owner, B, B)), reads(finish(owner, A))], [[B, A], [B], [A]].map((ids) => ids.map(String)));
});

test('a log the board cannot read refuses the request that would add to it, and leaves it undecided', () => {
  const damaged = { ...recordOf(ASK), log: () => { throw new BoardRefusal('bad-record', 'the record cannot be read'); } };
  const asked = file(owner, B, A);
  assert.equal(isDecided(damaged, asked), false);
  assert.equal(answer(decideRequest({ record: damaged, grants, entry: asked, origin: { verifiedBy: 'credential' }, now })), 'bad-record');
});
