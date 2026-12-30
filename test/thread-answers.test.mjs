import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, newRecurringFact } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { answerOfListing, listingGiven, threadShown, threadsShown } from '../src/thread-answers.mjs';
import { listingAsked } from '../src/thread-listing.mjs';
import { heldFacts, heldLog, unreadableMessage } from '../src/unreadable.mjs';

const [owner, agent, other] = ['owner', 'run/agent', 'run/other'].map((text) => MemberId.parse(text));
const id = (letter) => BoardId.parse(`01JDQ0000000000000000000${letter}0`);
const [A, B, C, D] = ['A', 'B', 'C', 'D'].map(id);
const AT = '2026-12-19T10:00:00.000Z';
const plain = (value) => JSON.parse(JSON.stringify(value));

const unreadable = (which) => () => { throw unreadableMessage(which); };
const delivered = (which) => ['delivered', () => newFact({ fact: 'delivered', about: which, by: agent, at: AT })];
const filed = (which, number, thread) => [String(number), () => newRecurringFact({ id: D, number, fact: 'filed', about: which, by: agent, at: AT, thread })];
/** A message as a board's look-up gives it: whom it is between, and what reads its post, its facts and its log. */
const message = (which, { from = agent, to = owner, thread = A, held = [delivered(which)], post } = {}) => ({
  id: which,
  address: { from, to },
  post: post ?? (() => newPost({ id: which, from, to, text: `text of ${which}`, verifiedBy: 'credential', thread, at: AT, filedBy: 'agent', threadOf: () => undefined })),
  facts: () => heldFacts(held),
  log: () => heldLog(held),
});
const idsShown = (reader, thread, messages) => threadShown(reader, thread, messages).map((post) => String(post.id));
const isUnknownThread = (error) => error instanceof BoardRefusal && error.code === 'unknown-thread';

test('a thread is its posts in the order they are given, each whole with its facts and how it was filed', () => {
  const [first, second] = threadShown(owner, A, [message(A), message(B, { from: owner, to: agent, held: [delivered(B), filed(B, 1, C), filed(B, 2, A)] })]);
  assert.deepEqual(plain(first), { kind: 'post', id: A.toString(), from: 'run/agent', to: 'owner', text: `text of ${A}`, verifiedBy: 'credential', thread: A.toString(), at: AT, filedBy: 'agent', facts: { delivered: AT } });
  assert.deepEqual([second.from.toString(), plain(second.facts)], ['owner', { delivered: AT, filed: { thread: A.toString(), by: 'run/agent', at: AT } }]);
});

test('A38: a thread holds the posts filed into it last and none that were filed on, wherever each was posted', () => {
  const messages = [message(A), message(B, { held: [filed(B, 1, C)] }), message(C, { thread: C, held: [filed(C, 1, A)] })];
  assert.deepEqual([idsShown(owner, A, messages), idsShown(owner, C, messages)], [[A, C].map(String), [B.toString()]]);
});

test('A43: a post between two others in the thread is not shown, and a thread that holds only such posts is one the board does not hold', () => {
  const messages = [message(A), message(B, { to: other })];
  assert.deepEqual([idsShown(owner, A, messages), idsShown(other, A, messages), idsShown(agent, A, messages)], [[A.toString()], [B.toString()], [A, B].map(String)]);
  assert.throws(() => threadShown(other, A, [message(A)]), isUnknownThread);
  assert.throws(() => threadShown(owner, A, []), isUnknownThread);
  assert.throws(() => threadShown(owner, A, [message(A, { held: [filed(A, 1, C)] })]), isUnknownThread);
});

test('a post the board cannot read stands in its place in the thread it was filed into last, and hides none of the others', () => {
  const messages = [message(A, { post: unreadable(A) }), message(B, { held: [['1', unreadable(B)]] }), message(C, { post: unreadable(C), held: [filed(C, 1, D)] }), message(D)];
  const shown = threadShown(owner, A, messages);
  assert.deepEqual(shown.map((item) => [String(item.id), item.unreadable !== undefined]), [[A.toString(), true], [B.toString(), true], [D.toString(), false]]);
});

test("a listed thread's other participants are given with the fields the reader is listed them under and their state, and the reader is not among them", async () => {
  const thread = { id: A, first: A, last: B, lastFrom: agent, unread: 1, participants: [owner, agent, other] };
  const standIn = { id: B, unreadable: 'why' };
  const asked = [];
  const memberState = async (member) => {
    asked.push(member.toString());
    return member.equals(agent) ? { state: 'working', since: AT, means: 'not given here' } : { state: 'offline', means: '' };
  };
  const listed = [{ id: agent, project: 'agent-board', effort: 'threads', role: 'builder', files: { at: '/in/a', seen: '/in/a' } }];
  const [shown, unread] = await threadsShown(owner, [thread, standIn], { listed, lookUps: { memberState, successorOf: async () => undefined } });
  assert.deepEqual(plain(shown.participants), [{ id: 'run/agent', project: 'agent-board', effort: 'threads', role: 'builder', state: 'working', since: AT }, { id: 'run/other', state: 'offline' }]);
  assert.deepEqual([shown.unread, unread, asked.sort()], [1, standIn, ['run/agent', 'run/other']]);
});

test('A70, A75: threadShown honours custom maySee, and answerOfListing passes unchanged answers through without means', () => {
  const between = message(B, { from: agent, to: other });
  assert.deepEqual(threadShown(owner, A, [between], () => true).map((post) => String(post.id)), [B.toString()]);
  assert.deepEqual(answerOfListing({ unchanged: true, revision: 'abc' }), { unchanged: true, revision: 'abc' });
  assert.equal(listingGiven({ threads: [], labels: [], asked: listingAsked({}), revision: 'abc' }).revision, 'abc');
});
