import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { HEARTBEAT_SESSION, SessionId } from '../src/session-id.mjs';
import { applyBaseline, applyLayer } from '../src/member-events.mjs';
import { armedReceiverOf, parseMemberRecord, serialiseMemberRecord } from '../src/member-record.mjs';
import { stateOf } from '../src/member-state.mjs';
import { session, newer, waiter, newerWaiter, secondToLand, harness, otherHarness, turnLease, refusedAsBadRecord, text, at, record, attached, alive } from './support/values/member-records.mjs';

test('a waiter armed with no record starts the session\'s record out of a turn, listening from its arming', () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, until: at(6), harness });
  assert.deepEqual(armed, { session: 'the-session', waiter: waiter.toString(), until: text(6), waiterSince: text(1), renewedAt: text(1), harness, turn: 'out' });
  assert.deepEqual(stateOf(armed, alive(2)), { state: 'listening', since: text(1), waiterAttached: true });
});

test('a waiter armed for a new session takes the record, keeping nothing of the old session', () => {
  const old = attached({ ended: text(9), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  const taken = applyBaseline(old, { kind: 'waiter-armed', session: newer, at: at(10), waiter: newerWaiter, replaces: waiter, until: at(15), harness: otherHarness });
  assert.deepEqual(taken, { session: 'a-newer-session', waiter: newerWaiter.toString(), until: text(15), waiterSince: text(10), renewedAt: text(10), harness: otherHarness, turn: 'out' });
});

test('a waiter armed again for the same session keeps the turn, and keeps the harness\'s end only where the harness is the same process', () => {
  const old = attached({ until: text(5), ended: text(9), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  const rearmed = (process) => applyBaseline(old, { kind: 'waiter-armed', session, at: at(10), waiter: newerWaiter, replaces: waiter, until: at(15), harness: process });
  const { ended: _ended, ...oldWithoutEnd } = old;
  assert.deepEqual(rearmed({ ...harness }), { ...old, waiter: newerWaiter.toString(), until: text(15), waiterSince: text(10), renewedAt: text(10) });
  const others = { 'another start time': otherHarness, 'another host': { ...harness, host: 'another-host' }, 'another process id': { ...harness, pid: 4243 } };
  for (const [what, process] of Object.entries(others)) {
    assert.deepEqual(rearmed(process), { ...oldWithoutEnd, waiter: newerWaiter.toString(), until: text(15), waiterSince: text(10), renewedAt: text(10), harness: process }, what);
  }
});

test('a waiter armed holds its own frozen copy of the harness it was given', () => {
  const given = { host: 'the-host', pid: 7, startedAt: 'then' };
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, until: at(6), harness: given });
  assert.deepEqual(armed.harness, given);
  assert.equal(Object.isFrozen(armed.harness), true);
  assert.equal(Object.isFrozen(given), false);
});

test("an arming is let in only in place of the receiver it found as the record's waiter, so of armings made on one record the first to land is the member's receiver", () => {
  const held = attached();
  const arming = (receiver, found) => ({ kind: 'waiter-armed', session, at: at(2), waiter: receiver, until: at(40), harness, ...(found === undefined ? {} : { replaces: found }) });
  const firstLanded = applyBaseline(held, arming(newerWaiter, waiter));
  assert.equal(firstLanded.waiter, newerWaiter.toString());
  assert.equal(applyBaseline(firstLanded, arming(secondToLand, waiter)), firstLanded, 'the second arming found the receiver the first replaced');
  assert.equal(applyBaseline(held, arming(secondToLand)), held, 'an arming that found no receiver, on a record that holds one');
});

test('an arming that found a receiver armed is let in after a heartbeat took the record', () => {
  const deaf = attached({ until: text(5) });
  const heartbeats = applyBaseline(deaf, { kind: 'heartbeat', at: at(6), until: at(9), harnessLives: 'alive' });
  assert.equal(heartbeats.waiter, undefined);
  const armed = applyBaseline(heartbeats, { kind: 'waiter-armed', session: newer, at: at(7), waiter: newerWaiter, replaces: waiter, until: at(40), harness });
  assert.deepEqual([armed.session, armed.waiter], [newer.toString(), newerWaiter.toString()]);
});

test('an arming made again once it has landed leaves the record it made', () => {
  const landed = applyBaseline(attached(), { kind: 'waiter-armed', session, at: at(2), waiter: newerWaiter, replaces: waiter, until: at(40), harness });
  assert.equal(applyBaseline(landed, { kind: 'waiter-armed', session, at: at(2), waiter: newerWaiter, replaces: waiter, until: at(40), harness }), landed);
});

test('a renewal moves the lease and leaves everything else', () => {
  const given = attached({ until: text(5), ended: text(3), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(applyBaseline(given, { kind: 'renewed', session, at: at(4), waiter, until: at(9) }), { ...given, until: text(9), renewedAt: text(4) });
});

test('a renewal of a live lease whose attaching the record does not hold leaves the attaching unknown', () => {
  const unknownSince = record({ waiter: waiter.toString(), until: text(5) });
  assert.deepEqual(applyBaseline(unknownSince, { kind: 'renewed', session, at: at(4), waiter, until: at(9) }), { ...unknownSince, until: text(9), renewedAt: text(4) });
});

test("a renewal or a waiter's end from a receiver other than the record's waiter leaves the record, so a newer one stays attached, and with no record starts none", () => {
  const newers = attached({ waiter: newerWaiter.toString() });
  for (const event of [{ kind: 'renewed', until: at(40) }, { kind: 'waiter-ended' }]) {
    const fromTheRetired = { ...event, session, at: at(7), waiter };
    assert.equal(applyBaseline(newers, fromTheRetired), newers, event.kind);
    assert.equal(applyBaseline(newers, { ...event, session, at: at(7) }), newers, `${event.kind} naming no waiter`);
    assert.equal(applyBaseline(undefined, fromTheRetired), undefined, `${event.kind} with no record`);
  }
  assert.deepEqual(stateOf(newers, alive(8)), { state: 'listening', since: text(0), waiterAttached: true });
});

test("a waiter that ends is recorded as ended, holds no lease, and stays the member's receiver", () => {
  const live = attached({ turnSince: text(1) });
  const ended = applyBaseline(live, { kind: 'waiter-ended', session, at: at(7), waiter });
  assert.deepEqual(ended, { session: 'the-session', waiter: waiter.toString(), waiterEnded: text(7), harness, turn: 'out', turnSince: text(1) });
  assert.deepEqual(stateOf(ended, alive(8)), { state: 'deaf', since: text(7), waiterAttached: false });
  assert.ok(armedReceiverOf(ended).equals(waiter));
});

test("a renewal in the same millisecond as its waiter's end leaves the waiter ended, not listening", () => {
  const ended = applyBaseline(attached(), { kind: 'waiter-ended', session, at: at(7), waiter });
  const renewed = applyBaseline(ended, { kind: 'renewed', session, at: at(7), waiter, until: at(40) });
  assert.deepEqual(stateOf(renewed, alive(8)), { state: 'deaf', since: text(7), waiterAttached: false });
});

test('a renewal after a lapsed lease attaches it again, from the renewal', () => {
  const lapsed = attached({ until: text(5) });
  const renewed = applyBaseline(lapsed, { kind: 'renewed', session, at: at(7), waiter, until: at(40) });
  assert.deepEqual(stateOf(renewed, alive(8)), { state: 'listening', since: text(7), waiterAttached: true });
});

test("an ended waiter's renewal or end, however late, leaves the record, and an arming attaches a waiter again", () => {
  const ended = applyBaseline(attached(), { kind: 'waiter-ended', session, at: at(7), waiter });
  assert.equal(ended.waiterEnded, text(7));
  assert.equal(applyBaseline(ended, { kind: 'renewed', session, at: at(9), waiter, until: at(40) }), ended);
  assert.equal(applyBaseline(ended, { kind: 'waiter-ended', session, at: at(9), waiter }), ended);
  const rearmed = applyBaseline(ended, { kind: 'waiter-armed', session, at: at(9), waiter: newerWaiter, replaces: waiter, until: at(40), harness });
  assert.deepEqual([rearmed.waiterEnded, stateOf(rearmed, alive(10)).state], [undefined, 'listening']);
});

test('a waiter that ends after its lease lapsed stays deaf from the lapse', () => {
  const lapsed = attached({ until: text(5) });
  const ended = applyBaseline(lapsed, { kind: 'waiter-ended', session, at: at(7), waiter });
  assert.deepEqual([ended.until, ended.waiterEnded], [undefined, text(5)]);
  assert.deepEqual(stateOf(ended, alive(8)), { state: 'deaf', since: text(5), waiterAttached: false });
});

test('a harness that ends is recorded as ended at that time, and nothing else changes', () => {
  const live = attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(applyBaseline(live, { kind: 'harness-ended', session, at: at(7), harness }), { ...live, ended: text(7) });
});

test('a renewal, a waiter\'s end or a harness\'s end of another session leaves the record', () => {
  const live = attached();
  for (const event of [{ kind: 'renewed', until: at(40), waiter }, { kind: 'waiter-ended', waiter }, { kind: 'harness-ended', harness }]) {
    assert.equal(applyBaseline(live, { ...event, session: newer, at: at(7) }), live, event.kind);
  }
});

test('an event whose session is not a session id is refused bad-record, even where the record would ignore the event', () => {
  const newers = record({ waiter: newerWaiter.toString(), until: text(30), waiterSince: text(0) });
  for (const bad of ['the-session', undefined]) {
    assert.throws(() => applyBaseline(newers, { kind: 'renewed', session: bad, at: at(4), waiter, until: at(9) }), refusedAsBadRecord, `renewed ${bad}`);
    assert.throws(() => applyBaseline(undefined, { kind: 'harness-ended', session: bad, at: at(4) }), refusedAsBadRecord, `harness-ended ${bad}`);
    assert.throws(() => applyLayer(newers, { kind: 'turn-ended', session: bad, at: at(4) }), refusedAsBadRecord, `turn-ended ${bad}`);
  }
});

test('an event of a kind its function does not take is refused bad-record, naming the kinds it takes', () => {
  const namingBaseline = (error) => refusedAsBadRecord(error) && /baseline takes waiter-armed, renewed, waiter-ended, harness-ended and heartbeat/.test(error.message);
  const namingLayer = (error) => refusedAsBadRecord(error) && /layer takes turn-started, in-turn and turn-ended/.test(error.message);
  for (const kind of ['turn-started', 'other', 'constructor']) assert.throws(() => applyBaseline(undefined, { kind, session, at: at(1), until: at(2) }), namingBaseline, kind);
  for (const kind of ['renewed', 'other', 'toString']) assert.throws(() => applyLayer(undefined, { kind, session, at: at(1), turnLease }), namingLayer, kind);
});

test('an event without a time its kind needs is refused bad-record', () => {
  assert.throws(() => applyBaseline(undefined, { kind: 'renewed', session, at: at(1) }), refusedAsBadRecord);
  assert.throws(() => applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, harness }), refusedAsBadRecord);
  assert.throws(() => applyBaseline(undefined, { kind: 'harness-ended', session, harness }), refusedAsBadRecord);
  assert.throws(() => applyLayer(undefined, { kind: 'turn-started', session, at: at(1) }), refusedAsBadRecord);
  assert.throws(() => applyLayer(undefined, { kind: 'in-turn', session, at: at(1), turnLease: 0 }), refusedAsBadRecord);
});

test('an event that would make a record the parser refuses is refused bad-record', () => {
  const arming = { kind: 'waiter-armed', session, at: at(1), waiter, until: at(6) };
  for (const process of [{ ...harness, host: '' }, { ...harness, pid: 0 }, { ...harness, pid: '4242' }, { host: 'h', pid: 1 }, { ...harness, more: 1 }]) {
    assert.throws(() => applyBaseline(undefined, { ...arming, harness: process }), refusedAsBadRecord, JSON.stringify(process));
  }
  assert.throws(() => applyBaseline(undefined, { ...arming, waiter: 'not-a-board-id' }), refusedAsBadRecord);
});

test('an event whose waiter is text rather than a board id is refused bad-record', () => {
  assert.throws(() => applyBaseline(undefined, { kind: 'renewed', session, at: at(1), waiter: waiter.toString(), until: at(6) }), refusedAsBadRecord);
});

test('a harness\'s end with no record starts one holding the harness it names, ended, and no waiter', () => {
  assert.deepEqual(applyBaseline(undefined, { kind: 'harness-ended', session, at: at(7), harness, waiter }), { session: 'the-session', harness, ended: text(7), turn: 'out' });
});

test('a harness\'s end leaves a record of the session whose harness is another process, or that names none', () => {
  const rearmed = attached({ harness: otherHarness, waiter: newerWaiter.toString() });
  const noHarness = record({ waiter: waiter.toString(), until: text(30), waiterSince: text(0) });
  const ofAnotherHost = attached({ harness: { ...harness, host: 'another-host' } });
  for (const given of [rearmed, noHarness, ofAnotherHost]) assert.equal(applyBaseline(given, { kind: 'harness-ended', session, at: at(7), harness }), given);
});

test('a harness\'s end is refused bad-record for a harness process that is not a host, a process id and a start time', () => {
  for (const named of [{ ...harness, pid: 0 }, { host: 'h', pid: 1 }, 'the-host']) {
    assert.throws(() => applyBaseline(attached(), { kind: 'harness-ended', session, at: at(7), harness: named }), refusedAsBadRecord, JSON.stringify(named));
  }
});

test('a harness\'s end applied again after the session was armed by a resumed harness leaves the member listening', () => {
  const ended = applyBaseline(attached(), { kind: 'harness-ended', session, at: at(7), harness });
  const resumed = applyBaseline(ended, { kind: 'waiter-armed', session, at: at(8), waiter: newerWaiter, replaces: waiter, until: at(40), harness: otherHarness });
  const retried = applyBaseline(resumed, { kind: 'harness-ended', session, at: at(7), harness });
  assert.equal(retried, resumed);
  assert.equal(stateOf(retried, alive(9)).state, 'listening');
});

test('a change gives a frozen record and leaves the record it was given as it was', () => {
  const given = attached();
  const changed = applyLayer(applyBaseline(given, { kind: 'harness-ended', session, at: at(7), harness }), { kind: 'turn-started', session, at: at(8), turnLease });
  assert.equal(Object.isFrozen(changed), true);
  assert.deepEqual(given, { session: 'the-session', turn: 'out', waiter: waiter.toString(), until: text(30), waiterSince: text(0), harness });
});

const heartbeat = (minutes, until, harnessLives = 'alive') => ({ kind: 'heartbeat', at: at(minutes), until: at(until), harnessLives });

const heartbeats = (fields = {}) => Object.freeze({ session: HEARTBEAT_SESSION, until: text(6), waiterSince: text(1), renewedAt: text(1), turn: 'out', ...fields });

test("a heartbeat with no record starts the heartbeat's own record, listening from the heartbeat", () => {
  const started = applyBaseline(undefined, heartbeat(1, 6));
  assert.deepEqual(started, heartbeats());
  assert.deepEqual(stateOf(started, alive(2)), { state: 'listening', since: text(1), waiterAttached: true });
});

test("a heartbeat on its own record renews its lease, and one of no lease ends it", () => {
  assert.deepEqual(applyBaseline(heartbeats(), heartbeat(4, 9)), heartbeats({ until: text(9), renewedAt: text(4) }));
  assert.equal(stateOf(applyBaseline(heartbeats(), heartbeat(4, 4)), alive(4)).state, 'deaf');
});

test("a heartbeat takes a record that is deaf or offline, keeping nothing of it", () => {
  const taken = (minutes) => heartbeats({ until: text(minutes + 5), waiterSince: text(minutes), renewedAt: text(minutes) });
  const lapsed = attached({ until: text(5), turnSince: text(2) });
  const ended = attached({ ended: text(5), turn: 'in', turnSince: text(2), turnUntil: text(20) });
  assert.deepEqual(applyBaseline(lapsed, heartbeat(10, 15)), taken(10), 'deaf');
  assert.deepEqual(applyBaseline(ended, heartbeat(10, 15)), taken(10), 'ended');
  assert.deepEqual(applyBaseline(attached(), heartbeat(10, 15, 'gone')), taken(10), 'harness gone');
});

test("a heartbeat leaves a record whose waiter is attached or whose turn claim is live", () => {
  const listening = attached();
  const working = record({ harness, turn: 'in', turnSince: text(2), turnUntil: text(20) });
  assert.equal(applyBaseline(listening, heartbeat(10, 15)), listening);
  assert.equal(applyBaseline(listening, heartbeat(10, 15, 'unknown')), listening);
  assert.equal(applyBaseline(working, heartbeat(10, 15)), working);
});

test("a receiver arming takes the heartbeat's record back", () => {
  const armed = applyBaseline(heartbeats(), { kind: 'waiter-armed', session, at: at(3), waiter, until: at(30), harness });
  assert.deepEqual(armed, { session: 'the-session', waiter: waiter.toString(), until: text(30), waiterSince: text(3), renewedAt: text(3), harness, turn: 'out' });
});

test("a heartbeat names no session of its own, and is refused bad-record for a harness check that is not alive, gone or unknown", () => {
  assert.deepEqual(applyBaseline(undefined, { ...heartbeat(1, 6), session }), heartbeats());
  for (const harnessLives of [undefined, 'maybe']) assert.throws(() => applyBaseline(undefined, { ...heartbeat(1, 6), harnessLives }), refusedAsBadRecord, String(harnessLives));
});

test("the heartbeat's session is outside the harness sessions' grammar, and a record of it reads back", () => {
  assert.throws(() => SessionId.parse(HEARTBEAT_SESSION), BoardRefusal);
  assert.deepEqual(parseMemberRecord(serialiseMemberRecord(heartbeats())), heartbeats());
});

test('every event applied a second time leaves the record it gave the first time', () => {
  const baseline = [
    { kind: 'waiter-armed', session, at: at(3), waiter, until: at(30), harness },
    { kind: 'renewed', session, at: at(4), waiter, until: at(40) },
    { kind: 'waiter-ended', session, at: at(5), waiter },
    { kind: 'harness-ended', session, at: at(6), harness },
    heartbeat(7, 50, 'gone'),
  ];
  const layer = [
    { kind: 'turn-started', session, at: at(3), turnLease },
    { kind: 'in-turn', session, at: at(4), turnLease },
    { kind: 'turn-ended', session, at: at(5) },
  ];
  for (const event of baseline) {
    const once = applyBaseline(attached(), event);
    assert.deepEqual(applyBaseline(once, event), once, event.kind);
  }
  for (const event of layer) {
    const once = applyLayer(attached({ turn: 'in', turnSince: text(1), turnUntil: text(20) }), event);
    assert.deepEqual(applyLayer(once, event), once, event.kind);
  }
});

test("no event but the heartbeat is about the heartbeat's session: one naming it is refused bad-record", () => {
  const naming = [
    () => applyBaseline(undefined, { kind: 'waiter-armed', session: HEARTBEAT_SESSION, at: at(1), waiter, until: at(6), harness }),
    () => applyBaseline(heartbeats(), { kind: 'renewed', session: HEARTBEAT_SESSION, at: at(2), until: at(9) }),
    () => applyBaseline(heartbeats(), { kind: 'harness-ended', session: HEARTBEAT_SESSION, at: at(2), harness }),
    () => applyLayer(heartbeats(), { kind: 'turn-started', session: HEARTBEAT_SESSION, at: at(2), turnLease }),
  ];
  for (const apply of naming) assert.throws(apply, refusedAsBadRecord, apply.toString());
});

test("a harness's end that names no process ends the record of the waiter it carries where that record names no process either", () => {
  const noHarness = record({ waiter: waiter.toString(), until: text(30), waiterSince: text(0) });
  const ended = applyBaseline(noHarness, { kind: 'harness-ended', session, at: at(7), waiter });
  assert.deepEqual(ended, { ...noHarness, ended: text(7) });
  assert.equal(stateOf(ended, { now: at(8), harnessLives: 'unknown' }).state, 'offline');
});

test("a harness's end that names no process leaves a record armed since by another waiter that names no process, as a newer receiver of the session arms it", () => {
  const newers = record({ waiter: newerWaiter.toString(), until: text(30), waiterSince: text(5) });
  assert.equal(applyBaseline(newers, { kind: 'harness-ended', session, at: at(7), waiter }), newers);
  assert.equal(stateOf(newers, { now: at(8), harnessLives: 'unknown' }).state, 'listening');
});

test("a harness's end that names no process leaves a record of its own waiter that names a process", () => {
  const namesAProcess = attached();
  assert.equal(applyBaseline(namesAProcess, { kind: 'harness-ended', session, at: at(7), waiter }), namesAProcess);
});

test("a harness's end that names a process ends the record of that process, whichever waiter it carries", () => {
  const live = attached();
  assert.deepEqual(applyBaseline(live, { kind: 'harness-ended', session, at: at(7), harness, waiter: newerWaiter }), { ...live, ended: text(7) });
});

test("a harness's end that names neither a process nor a waiter is refused bad-record, as it is about no record", () => {
  for (const given of [undefined, record({ until: text(30), waiterSince: text(0) })]) {
    assert.throws(() => applyBaseline(given, { kind: 'harness-ended', session, at: at(7) }), refusedAsBadRecord, JSON.stringify(given));
  }
});
