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
const read = newFact({ fact: 'read', about: P1, by: critic, at: '2026-11-27T10:00:30.000Z' });

test('a post is one message row with its sender, recipient, thread, reply, what verified its sender, time and text', () => {
  assert.deepEqual(rowsOf([question, answer]).messages, [
    { id: P1.toString(), thread: P1.toString(), sender: 'run/builder', recipient: 'run/critic', replyTo: null, verifiedBy: 'grants-alone', at: '2026-11-27T10:00:00.000Z', text: 'ready?' },
    { id: P2.toString(), thread: P1.toString(), sender: 'run/critic', recipient: 'run/builder', replyTo: P1.toString(), verifiedBy: 'os-user', at: '2026-11-27T10:01:00.000Z', text: 'yes' },
  ]);
});

test('a fact is one fact row naming its message, kind, who brought it about and when', () => {
  assert.deepEqual(rowsOf([read]).facts, [{ message: P1.toString(), kind: 'read', by: 'run/critic', at: '2026-11-27T10:00:30.000Z' }]);
  assert.deepEqual(rowsOf([read]).messages, []);
});

test('a record given twice is one row', () => {
  const rows = rowsOf([question, read, question, read]);
  assert.deepEqual([rows.messages.length, rows.facts.length], [1, 1]);
});
