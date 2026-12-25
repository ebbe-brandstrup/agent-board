import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { rowsOf } from '../src/recorder/rows.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const [P1, P2] = ['01JDQ0000000000000000000P1', '01JDQ0000000000000000000P2'].map((text) => BoardId.parse(text));
const question = newPost({ id: P1, from: builder, to: critic, text: 'ready?', verifiedBy: 'grants-alone', at: '2026-11-27T10:00:00.000Z', threadOf: () => undefined });
const answer = newPost({ id: P2, from: critic, to: builder, text: 'yes', verifiedBy: 'os-user', replyTo: P1, at: '2026-11-27T10:01:00.000Z', threadOf: () => P1 });
/** A post as the board's records give it, with its place in the board's order of posts. */
const placed = (post, place) => Object.freeze({ ...post, place });
const read = newFact({ fact: 'read', about: P1, by: critic, at: '2026-11-27T10:00:30.000Z' });

test("a post is one message row with its place in the board's order, sender, recipient, thread, reply, what verified its sender, time and text", () => {
  assert.deepEqual(rowsOf([placed(question, 3), placed(answer, 7)]).messages, [
    { kind: 'post', id: P1.toString(), place: 3, thread: P1.toString(), sender: 'run/builder', recipient: 'run/critic', replyTo: null, verifiedBy: 'grants-alone', at: '2026-11-27T10:00:00.000Z', text: 'ready?' },
    { kind: 'post', id: P2.toString(), place: 7, thread: P1.toString(), sender: 'run/critic', recipient: 'run/builder', replyTo: P1.toString(), verifiedBy: 'os-user', at: '2026-11-27T10:01:00.000Z', text: 'yes' },
  ]);
});

test("a post given without its place in the board's order is refused, naming the post", () => {
  assert.throws(() => rowsOf([placed(question, 3), answer]), (error) => error instanceof TypeError && error.message.includes(P2.toString()) && error.message.includes('place'));
});

test('a fact is one fact row naming its id, message, kind, who brought it about and when, with no state or since', () => {
  assert.deepEqual(rowsOf([read]).facts, [{ id: P1.factId('read'), message: P1.toString(), kind: 'read', by: 'run/critic', at: '2026-11-27T10:00:30.000Z', state: null, since: null }]);
  assert.deepEqual(rowsOf([read]).messages, []);
});

test('an undeliverable fact is one fact row carrying the state and since it was written with, a since it did not know as none', () => {
  const undeliverable = (since) => newFact({ fact: 'undeliverable', about: P1, by: critic, at: '2026-11-27T10:05:00.000Z', state: 'deaf', since });
  assert.deepEqual(rowsOf([undeliverable('2026-11-27T10:00:00.000Z')]).facts, [{ id: P1.factId('undeliverable'), message: P1.toString(), kind: 'undeliverable', by: 'run/critic', at: '2026-11-27T10:05:00.000Z', state: 'deaf', since: '2026-11-27T10:00:00.000Z' }]);
  assert.deepEqual(rowsOf([undeliverable(undefined)]).facts.map(({ state, since }) => [state, since]), [['deaf', null]]);
});

test('a record given twice is one row', () => {
  const rows = rowsOf([placed(question, 3), read, placed(question, 3), read]);
  assert.deepEqual([rows.messages.length, rows.facts.length], [1, 1]);
});
