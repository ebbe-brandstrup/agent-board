import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { memberRecordOperations } from '../src/member-records.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';
import { virtualClock } from './clock.mjs';

const critic = MemberId.parse('run/critic');
const session = SessionId.parse('the-session');
const waiter = BoardId.parse('01JF0000000000000000000000');
const harness = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const START = msOfTime('2026-12-08T10:00:00.000Z');

/** A store of one board's member records held in memory, written whole by each change, as a board's store is. */
function memoryStore() {
  const records = new Map();
  return {
    records,
    read: async (member) => records.get(member.toString()),
    change: async (member, changeOf) => {
      const changed = await changeOf(records.get(member.toString()));
      if (changed !== undefined) records.set(member.toString(), changed);
      return changed;
    },
  };
}

/**
 * The operations over a fresh store, on a clock the case moves, with the harness process answered
 * `lives`, the processes asked of, and `armed.receiver` the receiver the board holds armed, which
 * the case may set.
 */
function operations(lives = 'alive') {
  const clock = virtualClock(START);
  const asked = [];
  const store = memoryStore();
  const armedNow = { receiver: waiter };
  const harnessLives = async (recorded) => {
    asked.push(recorded);
    return recorded === undefined ? 'unknown' : lives;
  };
  const armedReceiver = async () => armedNow.receiver;
  return { clock, asked, store, armed: armedNow, ops: memberRecordOperations(store, { clock, harnessLives, armedReceiver }) };
}

const armed = (until) => ({ kind: 'waiter-armed', session, at: START, waiter, until, harness });

test('a heartbeat alone keeps the member listening while its lease is live, and deaf from its lapse, never offline', async () => {
  const { clock, ops } = operations('gone');
  assert.deepEqual(await ops.heartbeat(critic, 1000), { present: true, until: timeText(START + 1000) });
  assert.deepEqual([await ops.memberState(critic), await ops.present(critic)], [{ state: 'listening', since: timeText(START) }, true]);
  clock.advance(1000);
  assert.deepEqual([await ops.memberState(critic), await ops.present(critic)], [{ state: 'deaf', since: timeText(START + 1000) }, false]);
});

test('a heartbeat of no lease ends the listening a heartbeat began', async () => {
  const { clock, ops } = operations();
  await ops.heartbeat(critic, 60_000);
  clock.advance(10);
  assert.deepEqual(await ops.heartbeat(critic, 0), { present: false });
  assert.deepEqual(await ops.memberState(critic), { state: 'deaf', since: timeText(START + 10) });
});

test("a heartbeat leaves a listening receiver's record as it is, and answers the presence that record gives", async () => {
  const { store, ops } = operations();
  const receivers = await ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual(await ops.heartbeat(critic, 60_000), { present: true, until: timeText(START + 5000) });
  assert.equal(store.records.get(critic.toString()), receivers);
});

test("a heartbeat takes the record of a receiver whose harness is gone, and answers the presence it wrote", async () => {
  const { store, ops } = operations('gone');
  await ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual(await ops.heartbeat(critic, 60_000), { present: true, until: timeText(START + 60_000) });
  assert.equal(store.records.get(critic.toString()).harness, undefined);
  assert.deepEqual([await ops.memberState(critic), await ops.present(critic)], [{ state: 'listening', since: timeText(START) }, true]);
});

test('a heartbeat of no lease answers that the member is not present', async () => {
  const { ops } = operations();
  assert.deepEqual(await ops.heartbeat(critic, 0), { present: false });
});

test('a receiver arming after heartbeats takes the record', async () => {
  const { ops } = operations();
  await ops.heartbeat(critic, 60_000);
  await ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual(await ops.memberRecord(critic), { session: 'the-session', waiter: waiter.toString(), until: timeText(START + 5000), waiterSince: timeText(START), harness, turn: 'out', baselineChangedAt: timeText(START) });
});

test("the state is read with the recorded harness process checked, so a gone harness is offline and not present", async () => {
  const live = operations('alive');
  await live.ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual([await live.ops.memberState(critic), await live.ops.present(critic)], [{ state: 'listening', since: timeText(START) }, true]);
  assert.deepEqual(live.asked.at(-1), harness);
  const gone = operations('gone');
  await gone.ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual([await gone.ops.memberState(critic), await gone.ops.present(critic)], [{ state: 'offline' }, false]);
});

test('a turn claim is working and present, from the turn layer the member records', async () => {
  const { ops } = operations();
  await ops.recordLayer(critic, { kind: 'turn-started', session, at: START, turnLease: 60_000 });
  assert.deepEqual([await ops.memberState(critic), await ops.present(critic)], [{ state: 'working', since: timeText(START) }, true]);
});

test('no record is deaf with no since, and not present', async () => {
  const { ops } = operations();
  assert.deepEqual([await ops.memberRecord(critic), await ops.memberState(critic), await ops.present(critic)], [undefined, { state: 'deaf' }, false]);
});

test("an arming is recorded only for the receiver the board holds armed when it is written", async () => {
  const { store, armed: armedNow, ops } = operations();
  const newer = BoardId.parse('01JF0000000000000000000001');
  armedNow.receiver = newer;
  assert.equal(await ops.recordBaseline(critic, armed(START + 5000)), undefined);
  assert.equal(store.records.has(critic.toString()), false);
  armedNow.receiver = waiter;
  assert.equal((await ops.recordBaseline(critic, { ...armed(START + 5000), armedReceiver: newer })).waiter, waiter.toString());
});
