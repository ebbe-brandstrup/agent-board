import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { returnedFacts, settledRetirements } from '../src/forwarder/returning.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';

const [builder, critic, lead, other] = ['run/builder', 'run/critic', 'run/lead', 'run/other'].map((id) => MemberId.parse(id));
const [P1, P2] = ['01JDQ0000000000000000000P1', '01JDQ0000000000000000000P2'].map((id) => BoardId.parse(id));
const NOW = '2026-12-25T10:00:00.000Z';

test('A53 each unread message of a retired member is returned, by the member, to its successor', () => {
  const facts = returnedFacts({ unread: [{ id: P1, to: critic }, { id: P2, to: critic }], successor: lead, now: NOW });
  assert.deepEqual(facts.map(({ fact, about, by, successor, at }) => [fact, `${about}`, `${by}`, `${successor}`, at]), [
    ['returned', `${P1}`, 'run/critic', 'run/lead', NOW],
    ['returned', `${P2}`, 'run/critic', 'run/lead', NOW],
  ]);
});

test('no message gives no fact', () => {
  assert.deepEqual(returnedFacts({ unread: [], successor: lead, now: NOW }), []);
});

test('A68 a settled retirement is not looked at again, until its successor changes, a message to its member is posted, or it is undone and made again', () => {
  const settled = settledRetirements();
  const [toLead, toOther, builders] = [{ member: critic, successor: lead }, { member: critic, successor: other }, { member: builder, successor: lead }];
  const lookedAt = (...retired) => settled.toLookAt(retired).map(({ member, successor }) => `${member} to ${successor}`);

  assert.deepEqual(lookedAt(toLead, builders), ['run/critic to run/lead', 'run/builder to run/lead'], 'neither is settled yet');
  settled.settle(toLead);
  assert.deepEqual(lookedAt(toLead, builders), ['run/builder to run/lead'], 'one settled says nothing of the other');
  settled.settle(builders);
  assert.deepEqual(lookedAt(toLead, builders), []);

  assert.deepEqual(lookedAt(toOther, builders), ['run/critic to run/other'], 'its successor changed');
  settled.settle(toOther);
  assert.deepEqual(lookedAt(toOther, builders), []);

  settled.posted(lead);
  assert.deepEqual(lookedAt(toOther, builders), [], 'a message to a member not retired changes nothing');
  settled.posted(critic);
  assert.deepEqual(lookedAt(toOther, builders), ['run/critic to run/other'], 'a message to its member was posted');
  settled.settle(toOther);

  assert.deepEqual(lookedAt(builders), [], 'it is undone');
  assert.deepEqual(lookedAt(toOther, builders), ['run/critic to run/other'], 'and made again');
});
