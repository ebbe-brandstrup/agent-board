import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { applyBaseline, applyLayer } from '../src/member-events.mjs';
import { presenceOf, stateOf } from '../src/member-state.mjs';
import { SessionId } from '../src/session-id.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const session = SessionId.parse('the-session');
const [waiter, newerWaiter] = [BoardId.parse('01JF0000000000000000000000'), BoardId.parse('01JF0000000000000000000001')];
const harness = Object.freeze({ host: 'the-host', pid: 4242, startedAt: 'Tue Dec  1 09:59:00 2026' });
const resumedHarness = Object.freeze({ ...harness, pid: 4243 });

/** The time `minutes` after ten o'clock on the first of December, as text and as milliseconds. */
const text = (minutes) => `2026-12-01T10:${String(minutes).padStart(2, '0')}:00.000Z`;
const at = (minutes) => msOfTime(text(minutes));

/** Records written by hand, each as an event at 10 left it: a waiter armed then, one ended then, and an arming of a newer receiver. */
const armedAtTen = Object.freeze({ session: 'the-session', waiter: waiter.toString(), until: text(30), waiterSince: text(10), harness, turn: 'out' });
const endedAtTen = Object.freeze({ session: 'the-session', waiter: waiter.toString(), waiterEnded: text(10), harness, turn: 'out' });
const newerArmedAtTen = Object.freeze({ ...armedAtTen, waiter: newerWaiter.toString(), harness: resumedHarness });
const inTurnSinceTen = Object.freeze({ turn: 'in', turnSince: text(10), turnUntil: text(50), layerChangedAt: text(10) });

const renewed = (minutes, until) => ({ kind: 'renewed', session, at: at(minutes), waiter, until: at(until) });
const waiterEnded = (minutes) => ({ kind: 'waiter-ended', session, at: at(minutes), waiter });
const harnessEnded = (minutes) => ({ kind: 'harness-ended', session, at: at(minutes), harness, waiter });
const heartbeat = (minutes, until) => ({ kind: 'heartbeat', at: at(minutes), until: at(until), harnessLives: 'unknown' });
/** A reader on another host, which cannot check the harness process, so the record alone says whether it ended. */
const elsewhere = (minutes) => ({ now: at(minutes), harnessLives: 'unknown' });

test("a waiter's end is recorded though its clock stepped back before the arming, at the time the waiter gave it", () => {
  const ended = applyBaseline(armedAtTen, waiterEnded(8));
  assert.deepEqual(ended, { ...endedAtTen, waiterEnded: text(8) });
  assert.deepEqual(stateOf(ended, elsewhere(8)), { state: 'deaf', since: text(8), waiterAttached: false });
});

test("a waiter recorded as ended is not attached at a reader whose clock stepped back before the end, and its since is the end", () => {
  assert.deepEqual(stateOf(endedAtTen, elsewhere(8)), { state: 'deaf', since: text(10), waiterAttached: false });
  assert.deepEqual(presenceOf(endedAtTen, elsewhere(8)), { present: false });
  assert.deepEqual(stateOf(endedAtTen, { now: at(8), harnessLives: 'gone' }), { state: 'offline', since: text(10), waiterAttached: false });
  const recorded = applyBaseline(armedAtTen, waiterEnded(12));
  assert.equal(stateOf(recorded, elsewhere(11)).state, 'deaf');
});

test("a renewal made after the waiter's clock stepped back gives the lease it says, the waiter attached since it was", () => {
  const given = applyBaseline(armedAtTen, renewed(8, 28));
  assert.deepEqual(given, { ...armedAtTen, until: text(28), renewedAt: text(8) });
  assert.equal(stateOf(given, elsewhere(27)).state, 'listening');
  assert.equal(stateOf(given, elsewhere(28)).state, 'deaf');
});

test("a renewal made again leaves the record its first writing gave, a turn that started since kept", () => {
  const once = applyBaseline(armedAtTen, renewed(12, 32));
  assert.deepEqual(applyBaseline(once, renewed(12, 32)), once);
  const inTurn = applyLayer(once, { kind: 'turn-started', session, at: at(13), turnLease: 60_000 });
  assert.deepEqual(applyBaseline(inTurn, renewed(12, 32)), inTurn);
});

test("an event of a retired or an ended waiter changes nothing, though what came after that waiter is stamped before it", () => {
  const heartbeatsAtTen = applyBaseline(undefined, heartbeat(10, 30));
  const records = { 'a newer receiver armed': newerArmedAtTen, 'the waiter ended': endedAtTen, 'a heartbeat took the record': heartbeatsAtTen };
  for (const [name, record] of Object.entries(records)) {
    for (const event of [renewed(12, 40), waiterEnded(12)]) assert.equal(applyBaseline(record, event), record, `${event.kind}, ${name}`);
  }
});

test("a harness's end is recorded though its clock stepped back before the last change, so the member is neither listening nor working", () => {
  const { harness: _harness, ...namingNone } = armedAtTen;
  for (const record of [armedAtTen, { ...armedAtTen, ...inTurnSinceTen }, namingNone]) {
    const ended = applyBaseline(record, { ...harnessEnded(8), harness: record.harness });
    assert.deepEqual(ended, { ...record, ended: text(8) });
    assert.deepEqual(stateOf(ended, elsewhere(8)), { state: 'offline', since: text(8), waiterAttached: false });
  }
});

test("a harness's end is recorded once: another receiver of the same process that sees it end changes nothing, whenever it is stamped", () => {
  const ended = applyBaseline(armedAtTen, harnessEnded(12));
  for (const minutes of [11, 12, 13]) assert.equal(applyBaseline(ended, { ...harnessEnded(minutes), waiter: newerWaiter }), ended, String(minutes));
});

test("a harness's end changes nothing of a record armed since for another process, though that arming is stamped before it", () => {
  assert.equal(applyBaseline(newerArmedAtTen, harnessEnded(12)), newerArmedAtTen);
});

test("a heartbeat made after the clock stepped back gives the lease it says, and not the longer one an earlier heartbeat gave", () => {
  const longer = applyBaseline(undefined, heartbeat(10, 50));
  const shorter = applyBaseline(longer, heartbeat(8, 9));
  assert.deepEqual(shorter, { ...longer, until: text(9), renewedAt: text(8) });
  assert.equal(stateOf(shorter, elsewhere(9)).state, 'deaf');
});

test("a renewal made once a forward step was put right brings the lease back to the clock, and an end made during the step is dated at the lease's lapse", () => {
  const renewedDuringTheStep = applyBaseline(armedAtTen, renewed(45, 55));
  const putRight = applyBaseline(renewedDuringTheStep, renewed(12, 32));
  assert.deepEqual([renewedDuringTheStep.until, putRight.until], [text(55), text(32)]);
  assert.deepEqual([stateOf(putRight, elsewhere(31)).state, stateOf(putRight, elsewhere(32)).state], ['listening', 'deaf']);
  const endedDuringTheStep = applyBaseline(armedAtTen, waiterEnded(45));
  assert.deepEqual(endedDuringTheStep, { ...endedAtTen, waiterEnded: text(30) });
  assert.deepEqual(stateOf(endedDuringTheStep, elsewhere(12)), { state: 'deaf', since: text(30), waiterAttached: false });
});
