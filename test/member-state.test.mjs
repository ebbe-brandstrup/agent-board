import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { armedReceiverOf } from '../src/member-record.mjs';
import { MemberId } from '../src/member-id.mjs';
import { answerOfPresence, ownPresenceOf, presenceOf, servedUntil, stateOf, withRetirement } from '../src/member-state.mjs';
import { session, waiter, harness, text, at, record, attached, alive } from './support/values/member-records.mjs';

test('a harness that ended is offline from its end', () => {
  const ended = attached({ ended: text(5) });
  assert.deepEqual(stateOf(ended, { now: at(10), harnessLives: 'unknown' }), { state: 'offline', since: text(5), waiterAttached: false });
});

test('a harness found gone by a check is offline from its waiter\'s end', () => {
  const lapsed = record({ until: text(5), waiterSince: text(0), harness });
  assert.deepEqual(stateOf(lapsed, { now: at(10), harnessLives: 'gone' }), { state: 'offline', since: text(5), waiterAttached: false });
});

test('a harness found gone after its turn\'s events is offline from the last of them, not from its waiter\'s end', () => {
  const killedInATurn = record({ waiterEnded: text(0), harness, turn: 'in', turnSince: text(1), turnUntil: text(30), layerChangedAt: text(20) });
  assert.deepEqual(stateOf(killedInATurn, { now: at(21), harnessLives: 'gone' }), { state: 'offline', since: text(20), waiterAttached: false });
});

test('a record left deaf by a turn of another process is deaf from that turn\'s last event', () => {
  const forkedTurn = record({ waiterEnded: text(0), harness, turn: 'in', turnSince: text(1), turnUntil: text(30), turnHarness: { ...harness, pid: 4343 }, layerChangedAt: text(20) });
  assert.deepEqual(stateOf(forkedTurn, alive(21)), { state: 'deaf', since: text(20), waiterAttached: false });
});

test('a turn claim not lapsed is working from the turn\'s start, with the waiter attached beside it', () => {
  const working = attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(stateOf(working, alive(10)), { state: 'working', since: text(2), waiterAttached: true });
});

test('a waiter attached out of a turn is listening from the later of the turn\'s end and the waiter\'s arming', () => {
  const armedAfterTurn = attached({ waiterSince: text(4), turnSince: text(2) });
  const turnEndedAfterArming = attached({ waiterSince: text(1), turnSince: text(3) });
  assert.deepEqual(stateOf(armedAfterTurn, alive(10)), { state: 'listening', since: text(4), waiterAttached: true });
  assert.deepEqual(stateOf(turnEndedAfterArming, alive(10)), { state: 'listening', since: text(3), waiterAttached: true });
});

test('a record with neither a live waiter nor a live turn claim is deaf from the later of the waiter\'s end and the claim\'s lapse', () => {
  const claimLapsedLast = record({ until: text(5), waiterSince: text(0), harness, turn: 'in', turnSince: text(1), turnUntil: text(7) });
  const waiterEndedLast = record({ until: text(8), waiterSince: text(0), harness, turn: 'in', turnSince: text(1), turnUntil: text(6) });
  assert.deepEqual(stateOf(claimLapsedLast, alive(10)), { state: 'deaf', since: text(7), waiterAttached: false });
  assert.deepEqual(stateOf(waiterEndedLast, alive(10)), { state: 'deaf', since: text(8), waiterAttached: false });
});

test('a turn that ends after its waiter\'s end is deaf from the turn\'s end', () => {
  const endedLate = record({ until: text(5), waiterSince: text(0), harness, turnSince: text(8) });
  assert.deepEqual(stateOf(endedLate, alive(10)), { state: 'deaf', since: text(8), waiterAttached: false });
});

test('a lapsed waiter is deaf from its lapse', () => {
  const lapsed = attached({ until: text(5) });
  assert.deepEqual(stateOf(lapsed, alive(5)), { state: 'deaf', since: text(5), waiterAttached: false });
  assert.equal(stateOf(lapsed, alive(4)).state, 'listening');
});

test("a harness found gone while its waiter's lease is live is offline from the waiter's last renewal, not its arming", () => {
  const renewedInALongTurn = attached({ waiterSince: text(0), renewedAt: text(19), until: text(30), turn: 'in', turnSince: text(1), turnUntil: text(31), layerChangedAt: text(1) });
  assert.deepEqual(stateOf(renewedInALongTurn, { now: at(20), harnessLives: 'gone' }), { state: 'offline', since: text(19), waiterAttached: false });
});

test('a gone harness is offline whatever the leases say', () => {
  const live = attached();
  assert.equal(stateOf(live, alive(10)).state, 'listening');
  assert.deepEqual(stateOf(live, { now: at(10), harnessLives: 'gone' }), { state: 'offline', since: text(0), waiterAttached: false });
});

test('a turn claim from a gone harness counts for nothing', () => {
  const claimOnly = record({ harness, turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(stateOf(claimOnly, alive(10)), { state: 'working', since: text(2), waiterAttached: false });
  assert.deepEqual(stateOf(claimOnly, { now: at(10), harnessLives: 'gone' }), { state: 'offline', since: text(2), waiterAttached: false });
});

test('a lapsed turn claim falls back to the baseline', () => {
  const listening = attached({ turn: 'in', turnSince: text(1), turnUntil: text(6) });
  assert.deepEqual(stateOf(listening, alive(10)), { state: 'listening', since: text(6), waiterAttached: true });
});

test('a waiter whose harness is gone is not attached', () => {
  const live = attached();
  assert.equal(stateOf(live, { now: at(10), harnessLives: 'unknown' }).waiterAttached, true);
  assert.equal(stateOf(live, { now: at(10), harnessLives: 'gone' }).waiterAttached, false);
});

test('no record is deaf with no since', () => {
  assert.deepEqual(stateOf(undefined, alive(10)), { state: 'deaf', waiterAttached: false });
});

test("the member's armed receiver is the record's waiter, and none where the record names none or there is none", () => {
  assert.ok(armedReceiverOf(attached()).equals(waiter));
  assert.equal(armedReceiverOf(record()), undefined);
  assert.equal(armedReceiverOf(undefined), undefined);
});

test("a member is present until the later of its live waiter lease and its live turn claim, and otherwise not present", () => {
  assert.deepEqual(presenceOf(attached(), alive(10)), { present: true, until: text(30) });
  assert.deepEqual(presenceOf(attached({ turn: 'in', turnSince: text(2), turnUntil: text(40) }), alive(10)), { present: true, until: text(40) });
  assert.deepEqual(presenceOf(record({ until: text(5), turn: 'in', turnSince: text(2), turnUntil: text(40) }), alive(10)), { present: true, until: text(40) });
  assert.deepEqual(presenceOf(attached({ until: text(5) }), alive(10)), { present: false });
  assert.deepEqual(presenceOf(attached(), { now: at(10), harnessLives: 'gone' }), { present: false });
  assert.deepEqual(presenceOf(undefined, alive(10)), { present: false });
});

test("a member's own presence says whether its receiver is attached and whether it ended, in a turn or not", () => {
  const inATurn = { turn: 'in', turnSince: text(2), turnUntil: text(40) };
  const lapsed = { until: text(5) };
  const ended = { until: undefined, waiterSince: undefined, waiterEnded: text(5) };
  const gone = { now: at(10), harnessLives: 'gone' };
  const facts = (held, reading = alive(10)) => {
    const { present, receiverAttached, receiverEnded } = ownPresenceOf(held, reading);
    return { present, receiverAttached, receiverEnded };
  };
  assert.deepEqual(facts(attached()), { present: true, receiverAttached: true, receiverEnded: false }, 'attached between turns');
  assert.deepEqual(facts(attached(inATurn)), { present: true, receiverAttached: true, receiverEnded: false }, 'attached in a turn');
  assert.deepEqual(facts(attached(lapsed)), { present: false, receiverAttached: false, receiverEnded: false }, 'lapsed between turns');
  assert.deepEqual(facts(attached({ ...lapsed, ...inATurn })), { present: true, receiverAttached: false, receiverEnded: false }, 'lapsed in a turn');
  assert.deepEqual(facts(attached(ended)), { present: false, receiverAttached: false, receiverEnded: true }, 'ended between turns');
  assert.deepEqual(facts(attached({ ...ended, ...inATurn })), { present: true, receiverAttached: false, receiverEnded: true }, 'ended in a turn');
  assert.deepEqual(facts(attached(), gone), { present: false, receiverAttached: false, receiverEnded: false }, 'its lease live and its harness process gone, between turns');
  assert.deepEqual(facts(attached(inATurn), gone), { present: false, receiverAttached: false, receiverEnded: false }, 'its lease live and its harness process gone, in a turn');
  assert.deepEqual(facts(record({ until: text(30) })), { present: true, receiverAttached: true, receiverEnded: false }, "a heartbeat's lease, which names no receiver");
});

test("a member's own presence names what its record holds and until when its receiver serves, and leaves out what the record does not hold", () => {
  assert.deepEqual(ownPresenceOf(attached(), alive(10)), { present: true, receiver: waiter, session: session.toString(), harness, receiverAttached: true, receiverEnded: false, servedUntil: at(30) });
  assert.deepEqual(ownPresenceOf(undefined, alive(10)), { present: false, receiverAttached: false, receiverEnded: false });
});

test('a presence is answered as it is, and an absence with what it means for a message posted to the member and how the member becomes present', () => {
  const present = { present: true, until: text(30) };
  assert.deepEqual(answerOfPresence(present), present);
  const { present: absent, means } = answerOfPresence({ present: false });
  assert.equal(absent, false);
  for (const part of [/neither in a turn nor listening/, /waits on the board unread/, /need not be posted again/, /`board heartbeat`/, /`board state`/]) assert.match(means ?? '', part);
});

test("A55 a retired member's state, presence and heartbeat name its successor and say to write to it, whatever its session is doing", () => {
  const [member, successor] = ['run/critic', 'run/lead'].map((id) => MemberId.parse(id));
  const working = attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) });
  for (const held of [working, attached({ until: text(5) }), undefined]) {
    const { state, since } = stateOf(held, alive(10));
    const presence = presenceOf(held, alive(10));
    for (const answer of [{ state, since, means: 'of the state' }, answerOfPresence({ present: presence.present }), answerOfPresence(presence)]) {
      const { retiredTo, means, ...rest } = withRetirement(answer, { member, successor });
      const { means: _, ...doing } = answer;
      assert.deepEqual([retiredTo, rest], [successor, doing]);
      assert.match(means, /^run\/critic is retired: a message posted to it is refused, and what it had not read is returned to its senders; run\/lead takes the place of run\/critic: any other member writes to run\/lead instead/);
      assert.deepEqual(withRetirement(answer, { member, successor: undefined }), answer);
    }
  }
});

test('a session is served until its waiter ended, or else until its lease lapses, and by none where there is no waiter or no record', () => {
  assert.deepEqual([undefined, record({}), attached({ until: text(20) }), record({ waiter: waiter.toString(), waiterEnded: text(10), harness })].map(servedUntil), [undefined, undefined, at(20), at(10)]);
});
