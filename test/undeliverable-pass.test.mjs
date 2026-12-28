import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { settledRetirements } from '../src/forwarder/returning.mjs';
import { awaitedMessages, undeliverableDecided } from '../src/forwarder/undeliverable-pass.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { EMPTY_WAKE_RECORD, withWake } from '../src/wake-record.mjs';
import { at, attached, harness, newer, text, turnLease } from './support/values/member-records.mjs';

const BOUND = 5 * 60_000;
/** Grants that define no member, so every message the pass follows is out of reach. */
const NO_GRANTS = Object.freeze({ members: new Map(), faults: [] });
const NOWHERE = Object.freeze({ host: 'another-host', observe: async () => ({ unreadable: 'not asked' }), bootStat: async () => undefined, readsStartTimes: true });

/**
 * A board's answers to the pass, written as values: `count` messages to as many members, each delivered
 * at ten o'clock with no outcome, every answer counted as one ask the pass makes of the board.
 */
function boardOfMessages(count) {
  const asks = { sinceProgress: 0, most: 0 };
  const asked = (answer) => {
    asks.sinceProgress += 1;
    asks.most = Math.max(asks.most, asks.sinceProgress);
    return answer;
  };
  const messages = Array.from({ length: count }, (_, index) => ({ id: BoardId.parse(`01JF${String(index).padStart(22, '0')}`), to: MemberId.parse(`run/member-${index}`) }));
  const store = {
    postedSince: async (cursor, progressed) => {
      const given = [];
      for (const message of cursor === undefined ? messages : []) {
        given.push(asked(message));
        await progressed();
      }
      return { messages: given, cursor: count };
    },
    deliveryOf: async () => asked({ at: text(0) }),
    outcomeFactsOf: async () => asked({}),
    memberRecordOf: async () => asked({ record: undefined }),
    wakeRecordOf: async () => asked({ record: EMPTY_WAKE_RECORD }),
    append: async (decided, progressed) => {
      for (const one of decided) {
        asked(one);
        await progressed();
      }
      return decided.length;
    },
  };
  const progressed = async () => {
    asks.sinceProgress = 0;
  };
  return { store, asks, progressed };
}

test('a pass over many followed messages reports progress after each message and each recipient, so no step of it grows with the board between two reports', async () => {
  const { store, asks, progressed } = boardOfMessages(40);
  const timing = { clock: { now: () => at(30) }, leases: { undeliverable: BOUND } };
  const written = await undeliverableDecided(store, awaitedMessages(settledRetirements()), { grantsNow: async () => NO_GRANTS, timing, here: NOWHERE, sayFault: () => {}, progressed });
  assert.equal(written, 40);
  assert.ok(asks.most <= 2, `at most two asks of the board between two reports of progress, and there were ${asks.most}`);
});

test('whether a message can be handed to its member is judged by the grants tables as they stand once the message is found due: none is undeliverable to a listening member they define by then, and one is while they define it no longer', async () => {
  const [defining, member] = [{ members: new Map([['run/member-0', {}]]), faults: [] }, attached({ until: text(59) })];
  const writtenWhere = async (before, once) => {
    const { store, progressed } = boardOfMessages(1);
    let tables = before;
    const rewrittenOnceDue = { ...store, memberRecordOf: async () => ({ record: member }), outcomeFactsOf: async (message) => { tables = once; return store.outcomeFactsOf(message); } };
    const timing = { clock: { now: () => at(30) }, leases: { undeliverable: BOUND } };
    return undeliverableDecided(rewrittenOnceDue, awaitedMessages(settledRetirements()), { grantsNow: async () => tables, timing, here: NOWHERE, sayFault: () => {}, progressed });
  };
  assert.deepEqual([await writtenWhere(NO_GRANTS, defining), await writtenWhere(defining, NO_GRANTS)], [0, 1]);
});

test('no message is undeliverable for want of its recipient in the grants while a table of theirs could not be read, as that table may define it', async () => {
  const cut = { members: new Map(), faults: [{ table: 'members.json', why: 'it is not JSON', members: undefined }] };
  const { store, progressed } = boardOfMessages(1);
  const listening = { ...store, memberRecordOf: async () => ({ record: attached({ until: text(59) }) }) };
  const timing = { clock: { now: () => at(30) }, leases: { undeliverable: BOUND } };
  assert.equal(await undeliverableDecided(listening, awaitedMessages(settledRetirements()), { grantsNow: async () => cut, timing, here: NOWHERE, sayFault: () => {}, progressed }), 0);
});

test('A24 a pass counts the turn a hand-over to another conversation began by the board\'s turn lease', async () => {
  const { store, progressed } = boardOfMessages(1);
  const [{ id }] = (await store.postedSince(undefined, progressed)).messages;
  const wakes = withWake(EMPTY_WAKE_RECORD, { session: newer, ids: [id], at: at(3), holder: harness }, new Set());
  const handedElsewhere = { ...store, memberRecordOf: async () => ({ record: attached({ until: text(59) }) }), wakeRecordOf: async () => ({ record: wakes }) };
  const writtenAt = async (minutes) => {
    const timing = { clock: { now: () => at(minutes) }, leases: { undeliverable: BOUND, turn: turnLease } };
    return undeliverableDecided(handedElsewhere, awaitedMessages(settledRetirements()), { grantsNow: async () => ({ members: new Map([['run/member-0', {}]]), faults: [] }), timing, here: NOWHERE, sayFault: () => {}, progressed });
  };
  assert.deepEqual([await writtenAt(17), await writtenAt(18)], [0, 1]);
});

test('A68 a run says whom each message it finds posted is to, once, as it finds it', async () => {
  const { store, progressed } = boardOfMessages(3);
  const told = [];
  const awaited = awaitedMessages({ ...settledRetirements(), posted: (to) => told.push(to.toString()) });
  const at30 = { now: at(30), bound: BOUND, sayFault: () => {}, progressed };
  await awaited.due(store, at30);
  await awaited.due(store, at30);
  assert.deepEqual(told, ['run/member-0', 'run/member-1', 'run/member-2']);
});

test('a message to a member whose messages are part-way returned is not due its undeliverable fact until they no longer are, and holds up no other', async () => {
  const { store, progressed } = boardOfMessages(2);
  let partWay = ['run/member-0'];
  const awaited = awaitedMessages({ ...settledRetirements(), isPartWay: (to) => partWay.includes(to.toString()) });
  const due = async () => (await awaited.due(store, { now: at(30), bound: BOUND, sayFault: () => {}, progressed })).map(({ to }) => to.toString());
  assert.deepEqual(await due(), ['run/member-1']);
  partWay = [];
  assert.deepEqual(await due(), ['run/member-0', 'run/member-1']);
});
