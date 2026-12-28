import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { RETURN_ASKS, returningPass, settledRetirements } from '../src/forwarder/returning.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { answeredWalk } from '../src/walk.mjs';

const [builder, critic, lead, other] = ['run/builder', 'run/critic', 'run/lead', 'run/other'].map((id) => MemberId.parse(id));
const [P1, P2, P3] = ['01JDQ0000000000000000000P1', '01JDQ0000000000000000000P2', '01JDQ0000000000000000000P3'].map((id) => BoardId.parse(id));
const NOW = '2026-12-25T10:00:00.000Z';

/** Grants of the four members, those `successors` names retired, each to the successor beside it. */
const grantsRetiring = (successors) => grantsFrom({
  members: Object.fromEntries([builder, critic, lead, other].map((member) => [member, successors[member] === undefined ? {} : { retiredTo: `${successors[member]}` }])),
});
const BOTH_RETIRED = grantsRetiring({ [critic]: lead, [builder]: other });
const CRITIC_RETIRED = grantsRetiring({ [critic]: lead });
const NONE_RETIRED = grantsRetiring({});

/**
 * One pass's walk, its asks answered from values: `unread`, the messages the look answers;
 * `rewritten`, the grants the tables give from that look on, the same as `grants` where not given; and
 * `written`, what the append answers. Gives the walk's result and each ask as text.
 */
async function onePass({ grants, rewritten = grants, settled = settledRetirements(), unread = [], written = () => unread.length, ...bound }) {
  const asks = [];
  const result = await answeredWalk(returningPass({ grants, settled, now: NOW, ...bound }), {
    [RETURN_ASKS.unread]: ({ members, most }) => {
      asks.push(`unread of ${members.join(', ')}${most === Infinity ? '' : `, ${most} at most`}`);
      return unread;
    },
    [RETURN_ASKS.grants]: () => rewritten,
    [RETURN_ASKS.append]: ({ decided }) => {
      asks.push(...decided.map(({ fact: { fact, about, by, successor, at }, message }) => `${fact} ${about} by ${by} to ${successor} at ${at}, of ${message.id}`));
      return written();
    },
  }, 'a pass');
  return { result, asks };
}

test("A53 each unread message of members retired in one change is returned by its own recipient and names that recipient's successor", async () => {
  const unread = [{ id: P1, to: critic }, { id: P2, to: builder }, { id: P3, to: critic }];
  const { result, asks } = await onePass({ grants: BOTH_RETIRED, unread, written: () => 2 });
  assert.deepEqual(asks, [
    'unread of run/builder, run/critic',
    `returned ${P1} by run/critic to run/lead at ${NOW}, of ${P1}`,
    `returned ${P2} by run/builder to run/other at ${NOW}, of ${P2}`,
    `returned ${P3} by run/critic to run/lead at ${NOW}, of ${P3}`,
  ]);
  assert.equal(result, 2, 'what the append wrote');
});

test('A68 a pass looks only at the members not settled, settles those it looks at, with nothing unread too, and then asks nothing', async () => {
  const settled = settledRetirements();
  assert.deepEqual(await onePass({ grants: CRITIC_RETIRED, settled }), { result: 0, asks: ['unread of run/critic'] });
  assert.deepEqual((await onePass({ grants: BOTH_RETIRED, settled })).asks, ['unread of run/builder']);
  assert.deepEqual(await onePass({ grants: BOTH_RETIRED, settled }), { result: 0, asks: [] });
});

test('a member whose returns were not appended is looked at again by the next pass', async () => {
  const settled = settledRetirements();
  const held = new Error('the record is held');
  const failing = () => {
    throw held;
  };
  await assert.rejects(onePass({ grants: CRITIC_RETIRED, settled, unread: [{ id: P1, to: critic }], written: failing }), held);
  assert.deepEqual((await onePass({ grants: CRITIC_RETIRED, settled })).asks, ['unread of run/critic']);
});

test('a pass given a bound looks for no more messages than it, and settles its members only once a look finds fewer', async () => {
  const settled = settledRetirements();
  const aPass = (unread) => onePass({ grants: BOTH_RETIRED, settled, unread, most: 2 });
  const returned = (id, by, successor) => `returned ${id} by ${by} to ${successor} at ${NOW}, of ${id}`;
  const look = 'unread of run/builder, run/critic, 2 at most';
  assert.deepEqual(await aPass([{ id: P1, to: critic }, { id: P2, to: builder }]), { result: 2, asks: [look, returned(P1, critic, lead), returned(P2, builder, other)] });
  assert.deepEqual(await aPass([{ id: P3, to: critic }]), { result: 1, asks: [look, returned(P3, critic, lead)] });
  assert.deepEqual(await aPass([]), { result: 0, asks: [] });
});

test("a member's messages are part-way returned from a pass that may have left some to the start of the next, whatever becomes of that one", async () => {
  const settled = settledRetirements();
  const failing = () => { throw new Error('the record is held'); };
  const partWay = () => [critic, builder].map(settled.isPartWay);
  const aPass = (more) => onePass({ grants: CRITIC_RETIRED, settled, unread: [{ id: P1, to: critic }], most: 1, ...more });
  await aPass();
  assert.deepEqual(partWay(), [true, false]);
  await assert.rejects(aPass({ written: failing }));
  assert.deepEqual(partWay(), [false, false], 'the next pass failed');
  await aPass();
  await aPass({ unread: [] });
  assert.deepEqual(partWay(), [false, false], 'the next pass found none');
});

test('A68 a member whose retirement one pass finds undone is looked at again once it is retired again, to the same successor', async () => {
  const settled = settledRetirements();
  await onePass({ grants: CRITIC_RETIRED, settled });
  assert.deepEqual((await onePass({ grants: NONE_RETIRED, settled })).asks, []);
  assert.deepEqual((await onePass({ grants: CRITIC_RETIRED, settled })).asks, ['unread of run/critic']);
});

test('A68 a settled retirement is not to be looked at, until its successor changes or a message to its member is posted', () => {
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
});

test('asking which retirements to look at changes nothing, whichever are asked about', () => {
  const settled = settledRetirements();
  settled.settle({ member: critic, successor: lead });
  assert.deepEqual(settled.toLookAt([]), []);
  assert.deepEqual(settled.toLookAt([{ member: critic, successor: lead }]), []);
});

test('an unread message is returned by the grants tables as they stand once it is found unread: to the successor they name then, and not at all where its member is no longer retired', async () => {
  const unread = [{ id: P1, to: critic }, { id: P2, to: builder }];
  const settled = settledRetirements();
  const { asks } = await onePass({ grants: BOTH_RETIRED, rewritten: grantsRetiring({ [builder]: lead }), settled, unread });
  assert.deepEqual(asks.slice(1), [`returned ${P2} by run/builder to run/lead at ${NOW}, of ${P2}`]);
  const lookedAt = (successors) => settled.toLookAt([...grantsRetiring(successors).retired].map(([member, successor]) => ({ member: MemberId.parse(member), successor }))).map(({ member }) => `${member}`);
  assert.deepEqual(lookedAt({ [critic]: lead, [builder]: lead }), ['run/critic'], 'only the retirement its messages were returned by is settled');
});

test('a member no longer retired once its unread messages are found is not left part-way returned', async () => {
  const settled = settledRetirements();
  await onePass({ grants: BOTH_RETIRED, rewritten: grantsRetiring({ [builder]: lead }), settled, unread: [{ id: P1, to: critic }, { id: P2, to: builder }], most: 2 });
  assert.deepEqual([critic, builder].map(settled.isPartWay), [false, true]);
});
