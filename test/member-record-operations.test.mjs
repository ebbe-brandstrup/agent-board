import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { memberRecordOperations } from '../src/member-records.mjs';
import { MemberId } from '../src/member-id.mjs';
import { meaningOfState } from '../src/records.mjs';
import { SessionId } from '../src/session-id.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';
import { virtualClock } from './support/values/clock.mjs';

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
    readOwn: async (member) => records.get(member.toString()),
    change: async (member, changeOf) => {
      const changed = await changeOf(records.get(member.toString()));
      if (changed !== undefined) records.set(member.toString(), changed);
      return changed;
    },
  };
}

/** The operations over a fresh store, on a clock the case moves, with the harness process answered `lives`, and the processes asked of. */
function operations(lives = 'alive') {
  const clock = virtualClock(START);
  const asked = [];
  const store = memoryStore();
  const harnessLives = async (recorded) => {
    asked.push(recorded);
    return recorded === undefined ? 'unknown' : lives;
  };
  return { clock, asked, store, ops: memberRecordOperations(store, { clock, harnessLives }) };
}

/** A member's state as the board answers it, with what it means. */
const said = (state, since) => ({ state, ...(since === undefined ? {} : { since }), means: meaningOfState(state) });

const armed = (until) => ({ kind: 'waiter-armed', session, at: START, waiter, until, harness });

test('a heartbeat alone keeps the member listening while its lease is live, and deaf from its lapse, never offline', async () => {
  const { clock, ops } = operations('gone');
  assert.deepEqual(await ops.heartbeat(critic, 1000), { present: true, until: timeText(START + 1000) });
  assert.deepEqual([await ops.memberState(critic), (await ops.present(critic)).present], [said('listening', timeText(START)), true]);
  clock.advance(1000);
  assert.deepEqual([await ops.memberState(critic), (await ops.present(critic)).present], [said('deaf', timeText(START + 1000)), false]);
});

test('a heartbeat of no lease ends the listening a heartbeat began', async () => {
  const { clock, ops } = operations();
  await ops.heartbeat(critic, 60_000);
  clock.advance(10);
  assert.deepEqual(await ops.heartbeat(critic, 0), { present: false });
  assert.deepEqual(await ops.memberState(critic), said('deaf', timeText(START + 10)));
});

test("the member's presence follows its last heartbeat, though the clock stepped back since the one before", async () => {
  const { clock, ops } = operations();
  await ops.heartbeat(critic, 3_600_000);
  clock.advance(-2000);
  assert.deepEqual(await ops.heartbeat(critic, 1), { present: true, until: timeText(START - 1999) });
  clock.advance(1);
  assert.equal((await ops.present(critic)).present, false);
});

test('a heartbeat whose write is made again, as where another write came first, gives a lease from the moment it is made again', async () => {
  const { clock, store } = operations();
  const madeTwice = {
    ...store,
    change: async (member, changeOf) => {
      await changeOf(undefined);
      clock.advance(5000);
      return store.change(member, changeOf);
    },
  };
  const ops = memberRecordOperations(madeTwice, { clock, harnessLives: async () => 'unknown' });
  assert.deepEqual(await ops.heartbeat(critic, 1000), { present: true, until: timeText(START + 6000) });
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
  assert.deepEqual([await ops.memberState(critic), (await ops.present(critic)).present], [said('listening', timeText(START)), true]);
});

test('a heartbeat of no lease answers that the member is not present', async () => {
  const { ops } = operations();
  assert.deepEqual(await ops.heartbeat(critic, 0), { present: false });
});

test('a receiver arming after heartbeats takes the record', async () => {
  const { ops, store } = operations();
  await ops.heartbeat(critic, 60_000);
  await ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual(await store.read(critic), { session: 'the-session', waiter: waiter.toString(), until: timeText(START + 5000), waiterSince: timeText(START), renewedAt: timeText(START), harness, turn: 'out' });
});

test("the state is read with the recorded harness process checked, so a gone harness is offline and not present, with no receiver attached", async () => {
  const live = operations('alive');
  await live.ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual([await live.ops.memberState(critic), (await live.ops.present(critic)).present], [said('listening', timeText(START)), true]);
  assert.deepEqual(live.asked.at(-1), harness);
  const gone = operations('gone');
  await gone.ops.recordBaseline(critic, armed(START + 5000));
  assert.deepEqual([await gone.ops.memberState(critic), (await gone.ops.present(critic)).present], [said('offline', timeText(START)), false]);
  const { present, receiverAttached } = await gone.ops.ownPresence(critic);
  assert.deepEqual({ present, receiverAttached }, { present: false, receiverAttached: false }, "the member's own presence");
});

test('a turn claim is working and present, from the turn layer the member records', async () => {
  const { ops } = operations();
  await ops.recordLayer(critic, { kind: 'turn-started', session, at: START, turnLease: 60_000 });
  assert.deepEqual([await ops.memberState(critic), (await ops.present(critic)).present], [said('working', timeText(START)), true]);
});

test('no record is deaf with no since, and not present', async () => {
  const { ops, store } = operations();
  assert.deepEqual([await store.read(critic), await ops.memberState(critic), (await ops.present(critic)).present], [undefined, said('deaf'), false]);
});

test("the armed receiver is the one the member's record holds, and none where it has no record, as presence names it beside whether the member is present", async () => {
  const { ops } = operations();
  assert.deepEqual([await ops.armedReceiver(critic), await ops.present(critic)], [undefined, { present: false }]);
  await ops.recordBaseline(critic, armed(START + 5000));
  assert.ok((await ops.armedReceiver(critic)).equals(waiter));
  const { present, receiver } = await ops.present(critic);
  assert.deepEqual([present, receiver?.toString()], [true, waiter.toString()]);
});

/**
 * A store of member records in memory whose writes are compare-and-sets, as a board's are: a change
 * is made on the record read, and made again where another write landed before it commits. A case
 * may hold the next change between its read and its commit.
 */
function storeWithAHeldWrite() {
  const store = memoryStore();
  let held;
  const change = async (member, changeOf) => {
    for (;;) {
      const read = store.records.get(member.toString());
      const changed = await changeOf(read);
      if (held !== undefined) {
        const { reached, resumed } = held;
        held = undefined;
        reached();
        await resumed;
      }
      if (store.records.get(member.toString()) !== read) continue;
      if (changed !== undefined) store.records.set(member.toString(), changed);
      return changed;
    }
  };
  const holdNextWrite = () => {
    let resume;
    const reached = new Promise((resolve) => { held = { reached: resolve, resumed: new Promise((resumeWith) => { resume = resumeWith; }) }; });
    return { reached, resume: () => resume() };
  };
  return { ...store, change, holdNextWrite };
}

test('an arming that lands while a retired receiver writes its end leaves the member listening', async () => {
  const store = storeWithAHeldWrite();
  const clock = virtualClock(START);
  const ops = memberRecordOperations(store, { clock, harnessLives: async () => 'alive' });
  const newer = BoardId.parse('01JF0000000000000000000001');
  const armingLands = (receiver) => ops.recordBaseline(critic, { ...armed(START + 60_000), waiter: receiver, at: START + 5, replaces: waiter });
  await ops.recordBaseline(critic, armed(START + 60_000));
  const held = store.holdNextWrite();
  const retiredsEnd = ops.recordBaseline(critic, { kind: 'waiter-ended', session, at: START + 10, waiter });
  await held.reached;
  await armingLands(newer);
  held.resume();
  await retiredsEnd;
  clock.advance(20);
  assert.equal((await ops.memberState(critic)).state, 'listening', JSON.stringify(await store.read(critic)));
});

test('A32 a member\'s state is answered with what it means, in the board\'s words for that state', async () => {
  const { clock, ops } = operations();
  assert.deepEqual(await ops.memberState(critic), { state: 'deaf', means: meaningOfState('deaf') });
  await ops.heartbeat(critic, 1000);
  assert.deepEqual(await ops.memberState(critic), { state: 'listening', since: timeText(START), means: meaningOfState('listening') });
  clock.advance(1000);
  assert.equal((await ops.memberState(critic)).means, meaningOfState('deaf'));
});

test("present names, beside the member's presence and armed receiver, the session and the harness process of the one record it read them from, and none of them where there is no record", async () => {
  const { ops } = operations();
  assert.deepEqual(await ops.present(critic), { present: false });
  await ops.recordBaseline(critic, armed(START + 1000));
  assert.deepEqual(await ops.present(critic), { present: true, receiver: waiter, session: session.toString(), harness });
});

test("a member's own presence is its record as its last write left it, where another reader's read may still see none", async () => {
  const { store, ops } = operations();
  await ops.recordBaseline(critic, armed(START + 5000));
  store.read = async () => undefined;
  assert.deepEqual(await ops.ownPresence(critic), { present: true, receiver: waiter, receiverAttached: true, receiverEnded: false, session: 'the-session', harness, servedUntil: START + 5000 });
  assert.deepEqual(await ops.present(critic), { present: false });
});

test("a member's own presence given the record its turn event left is that record's, asking the store nothing, and the record is of the other writers' last write too", async () => {
  const { clock, store, ops } = operations();
  await ops.recordBaseline(critic, armed(START + 5000));
  const working = await ops.recordLayer(critic, { kind: 'turn-started', session, at: START, turnLease: 60_000 });
  await ops.recordBaseline(critic, { kind: 'waiter-ended', session, at: START, waiter });
  const over = await ops.recordLayer(critic, { kind: 'turn-ended', session, at: START + 1 });
  clock.advance(1);
  store.readOwn = async () => assert.fail('the store was asked');
  const said = async (written) => {
    const { present, receiverAttached, receiverEnded } = await ops.ownPresence(critic, { written });
    return { present, receiverAttached, receiverEnded };
  };
  assert.deepEqual(await said(working), { present: true, receiverAttached: true, receiverEnded: false });
  assert.deepEqual(await said(over), { present: false, receiverAttached: false, receiverEnded: true });
});
