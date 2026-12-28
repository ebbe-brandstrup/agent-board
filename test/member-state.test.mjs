import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { armedReceiverOf } from '../src/member-record.mjs';
import { MemberId } from '../src/member-id.mjs';
import { answerOfPresence, hasLeft, presenceOf, stateOf, withRetirement } from '../src/member-state.mjs';
import { waiter, harness, text, at, record, attached, alive } from './support/values/member-records.mjs';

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

const MINUTE = 60_000;
/** The first minute of the hour at which the session a record is about has left, with a presence lease of 3 minutes and a turn's of 20; undefined for none. */
const leftFrom = (of) => Array.from({ length: 60 }, (_, minute) => minute).find((minute) => hasLeft(of, { now: at(minute), leases: { presence: 3 * MINUTE, turn: 20 * MINUTE } }));

test('a session has left where no record holds one, and as the lease of a waiter that recorded no end lapses, whatever turn the record claims', () => {
  assert.equal(leftFrom(undefined), 0);
  assert.equal(leftFrom(attached({ until: text(20) })), 20);
  assert.equal(leftFrom(attached({ until: text(20), turn: 'in', turnSince: text(2), turnUntil: text(50) })), 20);
});

test("a session whose waiter ended has left a turn's lease later, and, once a turn's end is recorded since, a presence lease after that", () => {
  const ended = (more = {}) => record({ waiter: waiter.toString(), waiterSince: text(0), waiterEnded: text(10), harness, ...more });
  assert.equal(leftFrom(ended()), 30);
  assert.equal(leftFrom(ended({ turnSince: text(5) })), 30, 'a turn that ended before the waiter did');
  assert.equal(leftFrom(ended({ turnSince: text(25) })), 28);
  assert.equal(leftFrom(ended({ turn: 'in', turnSince: text(11), turnUntil: text(40) })), 43, 'a turn whose claim lapses');
});
