import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { HEARTBEAT_SESSION, SessionId } from '../src/session-id.mjs';
import { applyBaseline, applyLayer } from '../src/member-events.mjs';
import { parseMemberRecord, serialiseMemberRecord } from '../src/member-record.mjs';
import { presenceOf, stateOf } from '../src/member-state.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const [session, newer] = [SessionId.parse('the-session'), SessionId.parse('a-newer-session')];
const [waiter, newerWaiter] = [BoardId.parse('01JF0000000000000000000000'), BoardId.parse('01JF0000000000000000000001')];
const harness = Object.freeze({ host: 'the-host', pid: 4242, startedAt: 'Tue Dec  1 09:59:00 2026' });
const otherHarness = Object.freeze({ host: 'the-host', pid: 4242, startedAt: 'Tue Dec  1 10:30:00 2026' });
const turnLease = 600_000;
const refusedAsBadRecord = (error) => error instanceof BoardRefusal && error.code === 'bad-record';

/** The time `minutes` after ten o'clock on the first of December, as text and as milliseconds. */
const text = (minutes) => `2026-12-01T10:${String(minutes).padStart(2, '0')}:00.000Z`;
const at = (minutes) => msOfTime(text(minutes));

/** A record written by hand: the session's, out of a turn, with `fields` over it. */
const record = (fields = {}) => Object.freeze({ session: session.toString(), turn: 'out', ...fields });
const attached = (fields = {}) => record({ waiter: waiter.toString(), until: text(30), waiterSince: text(0), harness, ...fields });

const alive = (minutes) => ({ now: at(minutes), harnessLives: 'alive' });

test('a harness that ended is offline from its end', () => {
  const ended = attached({ ended: text(5) });
  assert.deepEqual(stateOf(ended, { now: at(10), harnessLives: 'unknown' }), { state: 'offline', since: text(5), waiterAttached: false });
});

test('a harness found gone by a check is offline from its waiter\'s end', () => {
  const lapsed = record({ until: text(5), waiterSince: text(0), harness });
  assert.deepEqual(stateOf(lapsed, { now: at(10), harnessLives: 'gone' }), { state: 'offline', since: text(5), waiterAttached: false });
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

test('a gone harness is offline whatever the leases say', () => {
  const live = attached();
  assert.equal(stateOf(live, alive(10)).state, 'listening');
  assert.deepEqual(stateOf(live, { now: at(10), harnessLives: 'gone' }), { state: 'offline', waiterAttached: false });
});

test('a turn claim from a gone harness counts for nothing', () => {
  const claimOnly = record({ harness, turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(stateOf(claimOnly, alive(10)), { state: 'working', since: text(2), waiterAttached: false });
  assert.deepEqual(stateOf(claimOnly, { now: at(10), harnessLives: 'gone' }), { state: 'offline', waiterAttached: false });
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

test('a waiter armed with no record starts the session\'s record out of a turn, listening from its arming', () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, armedReceiver: waiter, until: at(6), harness });
  assert.deepEqual(armed, { session: 'the-session', waiter: waiter.toString(), until: text(6), waiterSince: text(1), harness, turn: 'out', baselineChangedAt: text(1) });
  assert.deepEqual(stateOf(armed, alive(2)), { state: 'listening', since: text(1), waiterAttached: true });
});

test('a waiter armed for a new session takes the record, keeping nothing of the old session', () => {
  const old = attached({ ended: text(9), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  const taken = applyBaseline(old, { kind: 'waiter-armed', session: newer, at: at(10), waiter: newerWaiter, armedReceiver: newerWaiter, until: at(15), harness: otherHarness });
  assert.deepEqual(taken, { session: 'a-newer-session', waiter: newerWaiter.toString(), until: text(15), waiterSince: text(10), harness: otherHarness, turn: 'out', baselineChangedAt: text(10) });
});

test('a waiter armed again for the same session keeps the turn, and keeps the harness\'s end only where the harness is the same process', () => {
  const old = attached({ until: text(5), ended: text(9), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  const rearmed = (process) => applyBaseline(old, { kind: 'waiter-armed', session, at: at(10), waiter: newerWaiter, armedReceiver: newerWaiter, until: at(15), harness: process });
  const { ended: _ended, ...oldWithoutEnd } = old;
  assert.deepEqual(rearmed({ ...harness }), { ...old, waiter: newerWaiter.toString(), until: text(15), waiterSince: text(10), baselineChangedAt: text(10) });
  const others = { 'another start time': otherHarness, 'another host': { ...harness, host: 'another-host' }, 'another process id': { ...harness, pid: 4243 } };
  for (const [what, process] of Object.entries(others)) {
    assert.deepEqual(rearmed(process), { ...oldWithoutEnd, waiter: newerWaiter.toString(), until: text(15), waiterSince: text(10), harness: process, baselineChangedAt: text(10) }, what);
  }
});

test('a waiter armed holds its own frozen copy of the harness it was given', () => {
  const given = { host: 'the-host', pid: 7, startedAt: 'then' };
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, armedReceiver: waiter, until: at(6), harness: given });
  assert.deepEqual(armed.harness, given);
  assert.equal(Object.isFrozen(armed.harness), true);
  assert.equal(Object.isFrozen(given), false);
});

test('a renewal moves the lease and leaves everything else, and a renewal of a lapsed lease attaches the waiter from the renewal', () => {
  const given = attached({ until: text(5), ended: text(3), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(applyBaseline(given, { kind: 'renewed', session, at: at(4), waiter, armedReceiver: waiter, until: at(9) }), { ...given, until: text(9), baselineChangedAt: text(4) });
  assert.deepEqual(applyBaseline(given, { kind: 'renewed', session, at: at(7), waiter, armedReceiver: waiter, until: at(12) }), { ...given, until: text(12), waiterSince: text(7), baselineChangedAt: text(7) });
});

test('a renewal of a live lease whose attaching the record does not hold leaves the attaching unknown', () => {
  const unknownSince = record({ waiter: waiter.toString(), until: text(5) });
  assert.deepEqual(applyBaseline(unknownSince, { kind: 'renewed', session, at: at(4), waiter, armedReceiver: waiter, until: at(9) }), { ...unknownSince, until: text(9), baselineChangedAt: text(4) });
});

test("a renewal or a waiter's end from a waiter other than the board's armed receiver is left out, even where the record still names that waiter, and starts no record", () => {
  const retiredsRecord = attached();
  for (const event of [{ kind: 'renewed', until: at(40) }, { kind: 'waiter-ended' }]) {
    for (const armedReceiver of [newerWaiter, undefined]) {
      const fromTheRetired = { ...event, session, at: at(7), waiter, armedReceiver };
      assert.equal(applyBaseline(retiredsRecord, fromTheRetired), retiredsRecord, `${event.kind} ${armedReceiver}`);
      assert.equal(applyBaseline(undefined, fromTheRetired), undefined, `${event.kind} ${armedReceiver}`);
    }
    assert.equal(applyBaseline(retiredsRecord, { ...event, session, at: at(7) }), retiredsRecord, `${event.kind} naming no waiter`);
  }
  assert.equal(stateOf(applyBaseline(retiredsRecord, { kind: 'waiter-ended', session, at: at(7), waiter, armedReceiver: newerWaiter }), alive(8)).state, 'listening');
});

test('a renewal naming a waiter on no record makes it the record\'s waiter, so its next renewal moves the lease', () => {
  const started = applyBaseline(undefined, { kind: 'renewed', session, at: at(1), waiter, armedReceiver: waiter, until: at(6) });
  assert.equal(started.waiter, waiter.toString());
  assert.equal(applyBaseline(started, { kind: 'renewed', session, at: at(4), waiter, armedReceiver: waiter, until: at(9) }).until, text(9));
});

test('a renewal from a waiter that is not the record\'s leaves the record', () => {
  const newers = record({ waiter: newerWaiter.toString(), until: text(5), waiterSince: text(0), harness });
  assert.equal(applyBaseline(newers, { kind: 'renewed', session, at: at(4), waiter, armedReceiver: waiter, until: at(30) }), newers);
  assert.equal(applyBaseline(newers, { kind: 'renewed', session, at: at(4), waiter: newerWaiter, armedReceiver: newerWaiter, until: at(30) }).until, text(30));
});

test('a waiter that ends sets the lease to its end and is no longer the record\'s waiter', () => {
  const live = attached({ turnSince: text(1) });
  const ended = applyBaseline(live, { kind: 'waiter-ended', session, at: at(7), waiter, armedReceiver: waiter });
  assert.deepEqual(ended, { session: 'the-session', until: text(7), harness, turn: 'out', turnSince: text(1), baselineChangedAt: text(7) });
  assert.deepEqual(stateOf(ended, alive(8)), { state: 'deaf', since: text(7), waiterAttached: false });
});

test('a waiter that ends after its lease lapsed stays deaf from the lapse', () => {
  const lapsed = attached({ until: text(5) });
  const ended = applyBaseline(lapsed, { kind: 'waiter-ended', session, at: at(7), waiter, armedReceiver: waiter });
  assert.equal(ended.until, text(5));
  assert.deepEqual(stateOf(ended, alive(8)), { state: 'deaf', since: text(5), waiterAttached: false });
});

test('a retired waiter\'s end leaves the newer waiter attached', () => {
  const newers = record({ waiter: newerWaiter.toString(), until: text(30), waiterSince: text(0), harness });
  const afterRetiredEnd = applyBaseline(newers, { kind: 'waiter-ended', session, at: at(7), waiter, armedReceiver: waiter });
  assert.equal(afterRetiredEnd, newers);
  assert.deepEqual(stateOf(afterRetiredEnd, alive(8)), { state: 'listening', since: text(0), waiterAttached: true });
  assert.equal(stateOf(applyBaseline(newers, { kind: 'waiter-ended', session, at: at(7), waiter: newerWaiter, armedReceiver: newerWaiter }), alive(8)).state, 'deaf');
});

test('a harness that ends is recorded as ended at that time, and nothing else changes', () => {
  const live = attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(applyBaseline(live, { kind: 'harness-ended', session, at: at(7), harness }), { ...live, ended: text(7), baselineChangedAt: text(7) });
});

test('a renewal, a waiter\'s end or a harness\'s end of another session leaves the record', () => {
  const live = attached();
  for (const event of [{ kind: 'renewed', until: at(40), waiter, armedReceiver: waiter }, { kind: 'waiter-ended', waiter, armedReceiver: waiter }, { kind: 'harness-ended', harness }]) {
    assert.equal(applyBaseline(live, { ...event, session: newer, at: at(7) }), live, event.kind);
  }
});

test('a turn that starts is working from its start until its lease lapses, and nothing else changes', () => {
  const given = attached({ turnSince: text(1) });
  const started = applyLayer(given, { kind: 'turn-started', session, at: at(2), turnLease });
  assert.deepEqual(started, { ...given, turn: 'in', turnSince: text(2), turnUntil: text(12), layerChangedAt: text(2) });
  assert.deepEqual(stateOf(started, alive(11)), { state: 'working', since: text(2), waiterAttached: true });
  assert.equal(stateOf(started, alive(12)).state, 'listening');
});

test('an event within a turn renews the claim from the event and keeps the turn\'s start', () => {
  const inTurn = attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(applyLayer(inTurn, { kind: 'in-turn', session, at: at(8), turnLease }), { ...inTurn, turnUntil: text(18), layerChangedAt: text(8) });
});

test('an event within a turn with no turn started starts one from the event', () => {
  const outOfTurn = attached({ turnSince: text(1) });
  assert.deepEqual(applyLayer(outOfTurn, { kind: 'in-turn', session, at: at(8), turnLease }), { ...outOfTurn, turn: 'in', turnSince: text(8), turnUntil: text(18), layerChangedAt: text(8) });
});

test('a turn that ends leaves the turn and drops its claim, so the waiter listens from the turn\'s end', () => {
  const inTurn = attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) });
  const ended = applyLayer(inTurn, { kind: 'turn-ended', session, at: at(5) });
  const { turnUntil: _claim, ...outOfTurn } = inTurn;
  assert.deepEqual(ended, { ...outOfTurn, turn: 'out', turnSince: text(5), layerChangedAt: text(5) });
  assert.deepEqual(stateOf(ended, alive(6)), { state: 'listening', since: text(5), waiterAttached: true });
});

test('a renewal and a turn\'s end applied in either order both land', () => {
  const inTurn = attached({ until: text(5), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  const renewal = { kind: 'renewed', session, at: at(4), waiter, armedReceiver: waiter, until: at(9) };
  const turnEnd = { kind: 'turn-ended', session, at: at(4) };
  const one = applyLayer(applyBaseline(inTurn, renewal), turnEnd);
  const other = applyBaseline(applyLayer(inTurn, turnEnd), renewal);
  assert.deepEqual(one, other);
  assert.deepEqual([one.until, one.turn, one.turnSince], [text(9), 'out', text(4)]);
});

test('an old session\'s layer event leaves a newer session\'s record', () => {
  const newers = Object.freeze({ session: newer.toString(), waiter: newerWaiter.toString(), until: text(30), waiterSince: text(10), turn: 'out' });
  for (const kind of ['turn-started', 'in-turn', 'turn-ended']) assert.equal(applyLayer(newers, { kind, session, at: at(11), turnLease }), newers, kind);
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
  assert.throws(() => applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, armedReceiver: waiter, harness }), refusedAsBadRecord);
  assert.throws(() => applyBaseline(undefined, { kind: 'harness-ended', session, harness }), refusedAsBadRecord);
  assert.throws(() => applyLayer(undefined, { kind: 'turn-started', session, at: at(1) }), refusedAsBadRecord);
  assert.throws(() => applyLayer(undefined, { kind: 'in-turn', session, at: at(1), turnLease: 0 }), refusedAsBadRecord);
});

test('an event that would make a record the parser refuses is refused bad-record', () => {
  const arming = { kind: 'waiter-armed', session, at: at(1), waiter, armedReceiver: waiter, until: at(6) };
  for (const process of [{ ...harness, host: '' }, { ...harness, pid: 0 }, { ...harness, pid: '4242' }, { host: 'h', pid: 1 }, { ...harness, more: 1 }]) {
    assert.throws(() => applyBaseline(undefined, { ...arming, harness: process }), refusedAsBadRecord, JSON.stringify(process));
  }
  assert.throws(() => applyBaseline(undefined, { ...arming, waiter: 'not-a-board-id' }), refusedAsBadRecord);
});

test('an event whose waiter is text rather than a board id is refused bad-record', () => {
  assert.throws(() => applyBaseline(undefined, { kind: 'renewed', session, at: at(1), waiter: waiter.toString(), until: at(6) }), refusedAsBadRecord);
});

test('a layer event that starts a record holds no waiter, whatever the event names', () => {
  for (const kind of ['turn-started', 'in-turn', 'turn-ended']) {
    assert.equal(Object.hasOwn(applyLayer(undefined, { kind, session, at: at(1), turnLease, waiter }), 'waiter'), false, kind);
  }
});

test('a harness\'s end with no record starts one holding the harness it names, ended, and no waiter', () => {
  assert.deepEqual(applyBaseline(undefined, { kind: 'harness-ended', session, at: at(7), harness, waiter }), { session: 'the-session', harness, ended: text(7), turn: 'out', baselineChangedAt: text(7) });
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
  const resumed = applyBaseline(ended, { kind: 'waiter-armed', session, at: at(8), waiter: newerWaiter, armedReceiver: newerWaiter, until: at(40), harness: otherHarness });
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

test('the record is written as JSON of its fields, and read back from that text', () => {
  const written = `{"session":"the-session","waiter":"${waiter}","until":"${text(30)}","waiterSince":"${text(0)}","harness":{"host":"the-host","pid":4242,"startedAt":"Tue Dec  1 09:59:00 2026"},"ended":"${text(20)}","baselineChangedAt":"${text(20)}","layerChangedAt":"${text(9)}","turn":"in","turnSince":"${text(2)}","turnUntil":"${text(12)}"}`;
  const parsed = parseMemberRecord(written);
  assert.deepEqual(parsed, { session: 'the-session', waiter: waiter.toString(), until: text(30), waiterSince: text(0), harness, ended: text(20), baselineChangedAt: text(20), layerChangedAt: text(9), turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(Object.isFrozen(parsed.harness), true);
  assert.deepEqual(JSON.parse(serialiseMemberRecord(parsed)), JSON.parse(written));
  assert.deepEqual(parseMemberRecord('{"session":"the-session","turn":"out"}'), { session: 'the-session', turn: 'out' });
});

test('text that is not a record is refused bad-record', () => {
  const pid = (value) => `{"session":"s","turn":"out","harness":{"host":"h","pid":${value},"startedAt":"t"}}`;
  for (const refused of [
    'not json', '[]', '{"turn":"out"}', '{"session":"s"}', '{"session":"bad session","turn":"out"}', '{"session":"s","turn":"maybe"}',
    '{"session":"s","turn":"out","until":"yesterday"}', '{"session":"s","turn":"out","waiter":"not-an-id"}', '{"session":"s","turn":"out","extra":1}',
    '{"session":"s","turn":"in"}', `{"session":"s","turn":"in","turnSince":"${text(1)}"}`, `{"session":"s","turn":"in","turnUntil":"${text(2)}"}`,
    `{"session":"s","turn":"out","turnSince":"${text(1)}","turnUntil":"${text(2)}"}`,
    pid(0), pid(1.5), pid('"4242"'), '{"session":"s","turn":"out","harness":{"host":"h","pid":1}}', '{"session":"s","turn":"out","harness":{"host":"h","pid":1,"startedAt":"t","more":1}}',
    '{"session":"s","turn":"out","harness":{"host":"","pid":1,"startedAt":"t"}}', '{"session":"s","turn":"out","harness":[]}',
    '{"session":"s","turn":"out","baselineChangedAt":"then"}', '{"session":"s","turn":"out","layerChangedAt":1}',
  ]) {
    assert.throws(() => parseMemberRecord(refused), refusedAsBadRecord, refused);
  }
});

const heartbeat = (minutes, until, harnessLives = 'alive') => ({ kind: 'heartbeat', at: at(minutes), until: at(until), harnessLives });
const heartbeats = (fields = {}) => Object.freeze({ session: HEARTBEAT_SESSION, until: text(6), waiterSince: text(1), turn: 'out', baselineChangedAt: text(1), ...fields });

test("a heartbeat with no record starts the heartbeat's own record, listening from the heartbeat", () => {
  const started = applyBaseline(undefined, heartbeat(1, 6));
  assert.deepEqual(started, heartbeats());
  assert.deepEqual(stateOf(started, alive(2)), { state: 'listening', since: text(1), waiterAttached: true });
});

test("a heartbeat on its own record renews its lease, and one of no lease ends it", () => {
  assert.deepEqual(applyBaseline(heartbeats(), heartbeat(4, 9)), heartbeats({ until: text(9), baselineChangedAt: text(4) }));
  assert.equal(stateOf(applyBaseline(heartbeats(), heartbeat(4, 4)), alive(4)).state, 'deaf');
});

test("a heartbeat takes a record that is deaf or offline, keeping nothing of it", () => {
  const taken = (minutes) => heartbeats({ until: text(minutes + 5), waiterSince: text(minutes), baselineChangedAt: text(minutes) });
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
  const armed = applyBaseline(heartbeats(), { kind: 'waiter-armed', session, at: at(3), waiter, armedReceiver: waiter, until: at(30), harness });
  assert.deepEqual(armed, { session: 'the-session', waiter: waiter.toString(), until: text(30), waiterSince: text(3), harness, turn: 'out', baselineChangedAt: text(3) });
});

test("a heartbeat names no session of its own, and is refused bad-record for a harness check that is not alive, gone or unknown", () => {
  assert.deepEqual(applyBaseline(undefined, { ...heartbeat(1, 6), session }), heartbeats());
  for (const harnessLives of [undefined, 'maybe']) assert.throws(() => applyBaseline(undefined, { ...heartbeat(1, 6), harnessLives }), refusedAsBadRecord, String(harnessLives));
});

test("the heartbeat's session is outside the harness sessions' grammar, and a record of it reads back", () => {
  assert.throws(() => SessionId.parse(HEARTBEAT_SESSION), BoardRefusal);
  assert.deepEqual(parseMemberRecord(serialiseMemberRecord(heartbeats())), heartbeats());
});

test("a member is present until the later of its live waiter lease and its live turn claim, and otherwise not present", () => {
  assert.deepEqual(presenceOf(attached(), alive(10)), { present: true, until: text(30) });
  assert.deepEqual(presenceOf(attached({ turn: 'in', turnSince: text(2), turnUntil: text(40) }), alive(10)), { present: true, until: text(40) });
  assert.deepEqual(presenceOf(record({ until: text(5), turn: 'in', turnSince: text(2), turnUntil: text(40) }), alive(10)), { present: true, until: text(40) });
  assert.deepEqual(presenceOf(attached({ until: text(5) }), alive(10)), { present: false });
  assert.deepEqual(presenceOf(attached(), { now: at(10), harnessLives: 'gone' }), { present: false });
  assert.deepEqual(presenceOf(undefined, alive(10)), { present: false });
});

test('every event applied a second time leaves the record it gave the first time', () => {
  const baseline = [
    { kind: 'waiter-armed', session, at: at(3), waiter, armedReceiver: waiter, until: at(30), harness },
    { kind: 'renewed', session, at: at(4), waiter, armedReceiver: waiter, until: at(40) },
    { kind: 'waiter-ended', session, at: at(5), waiter, armedReceiver: waiter },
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
    () => applyBaseline(undefined, { kind: 'waiter-armed', session: HEARTBEAT_SESSION, at: at(1), waiter, armedReceiver: waiter, until: at(6), harness }),
    () => applyBaseline(heartbeats(), { kind: 'renewed', session: HEARTBEAT_SESSION, at: at(2), until: at(9) }),
    () => applyBaseline(heartbeats(), { kind: 'harness-ended', session: HEARTBEAT_SESSION, at: at(2), harness }),
    () => applyLayer(heartbeats(), { kind: 'turn-started', session: HEARTBEAT_SESSION, at: at(2), turnLease }),
  ];
  for (const apply of naming) assert.throws(apply, refusedAsBadRecord, apply.toString());
});

/** Every kind, each as an event at `minutes` that would change `attached()` or a record in a turn, were it not late. */
const everyKind = (minutes) => [
  ['baseline', { kind: 'waiter-armed', session: newer, at: at(minutes), waiter: newerWaiter, armedReceiver: newerWaiter, until: at(50), harness: otherHarness }],
  ['baseline', { kind: 'renewed', session, at: at(minutes), waiter, armedReceiver: waiter, until: at(50) }],
  ['baseline', { kind: 'waiter-ended', session, at: at(minutes), waiter, armedReceiver: waiter }],
  ['baseline', { kind: 'harness-ended', session, at: at(minutes), harness }],
  ['baseline', { kind: 'heartbeat', at: at(minutes), until: at(50), harnessLives: 'gone' }],
  ['layer', { kind: 'turn-started', session, at: at(minutes), turnLease }],
  ['layer', { kind: 'in-turn', session, at: at(minutes), turnLease }],
  ['layer', { kind: 'turn-ended', session, at: at(minutes) }],
];
const applying = (layer) => (layer === 'baseline' ? applyBaseline : applyLayer);

const isArming = ([, { kind }]) => kind === 'waiter-armed';

test("an event of any kind but an arming earlier than its layer's last change leaves the record, and one no earlier changes it", () => {
  const changed = attached({ turn: 'in', turnSince: text(2), turnUntil: text(15), baselineChangedAt: text(10), layerChangedAt: text(10) });
  for (const [layer, event] of everyKind(9).filter((entry) => !isArming(entry))) assert.equal(applying(layer)(changed, event), changed, `${event.kind} at 9`);
  for (const [layer, event] of everyKind(10)) assert.notDeepEqual(applying(layer)(changed, event), changed, `${event.kind} at 10`);
});

test("an event's change records its time as its layer's last change, keeps the other layer's, and a take keeps none of it", () => {
  const given = attached({ baselineChangedAt: text(3), layerChangedAt: text(4) });
  for (const [layer, event] of everyKind(10)) {
    const changed = applying(layer)(given, event);
    const [own, other] = layer === 'baseline' ? ['baselineChangedAt', 'layerChangedAt'] : ['layerChangedAt', 'baselineChangedAt'];
    assert.equal(changed[own], text(10), event.kind);
    assert.equal(changed[other], changed.session === given.session ? given[other] : undefined, event.kind);
  }
});

test('a record of the shape without the last changes reads back, and takes every event', () => {
  const earlier = parseMemberRecord(JSON.stringify(attached()));
  assert.deepEqual(earlier, attached());
  for (const [layer, event] of everyKind(1)) assert.notDeepEqual(applying(layer)(earlier, event), earlier, event.kind);
});

test("a receiver's arming made again after a newer receiver armed leaves the newer receiver's record", () => {
  const first = { kind: 'waiter-armed', session, at: at(3), waiter, armedReceiver: waiter, until: at(30), harness };
  const newerArming = applyBaseline(applyBaseline(undefined, { ...first, armedReceiver: waiter }), { kind: 'waiter-armed', session: newer, at: at(4), waiter: newerWaiter, until: at(40), harness: otherHarness, armedReceiver: newerWaiter });
  assert.equal(applyBaseline(newerArming, { ...first, armedReceiver: newerWaiter }), newerArming);
});

test('a turn start or renewal made again after the turn ended leaves the member listening', () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, armedReceiver: waiter, until: at(30), harness });
  for (const late of [{ kind: 'turn-started', session, at: at(2), turnLease }, { kind: 'in-turn', session, at: at(3), turnLease }]) {
    const ended = applyLayer(applyLayer(armed, late), { kind: 'turn-ended', session, at: at(4) });
    assert.equal(stateOf(applyLayer(ended, late), alive(5)).state, 'listening', late.kind);
  }
});

test("a turn's end older than the next turn's start leaves the member working", () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, armedReceiver: waiter, until: at(30), harness });
  const nextTurn = applyLayer(applyLayer(armed, { kind: 'turn-started', session, at: at(2), turnLease }), { kind: 'turn-started', session, at: at(5), turnLease });
  assert.equal(stateOf(applyLayer(nextTurn, { kind: 'turn-ended', session, at: at(4) }), alive(6)).state, 'working');
});

test("an event at the same time as its layer's last change applies, as it does applied again", () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, armedReceiver: waiter, until: at(30), harness });
  const started = applyLayer(armed, { kind: 'turn-started', session, at: at(2), turnLease });
  const endedAtOnce = applyLayer(started, { kind: 'turn-ended', session, at: at(2) });
  assert.equal(stateOf(endedAtOnce, alive(3)).state, 'listening');
  assert.deepEqual(applyLayer(endedAtOnce, { kind: 'turn-ended', session, at: at(2) }), endedAtOnce);
});

test("an arming of the board's armed receiver applies though it is earlier than the baseline's last change", () => {
  const later = attached({ baselineChangedAt: text(20) });
  const arming = { kind: 'waiter-armed', session: newer, at: at(10), waiter: newerWaiter, until: at(40), harness: otherHarness, armedReceiver: newerWaiter };
  const armed = applyBaseline(later, arming);
  assert.deepEqual([armed.session, armed.waiter, armed.baselineChangedAt], [newer.toString(), newerWaiter.toString(), text(10)]);
});

test("an arming of a receiver the board does not hold armed leaves the record though it is later, and starts none", () => {
  const given = attached({ baselineChangedAt: text(5) });
  for (const armedReceiver of [newerWaiter, undefined]) {
    const arming = { kind: 'waiter-armed', session: newer, at: at(10), waiter, until: at(40), harness, armedReceiver };
    assert.equal(applyBaseline(given, arming), given, String(armedReceiver));
    assert.equal(applyBaseline(undefined, arming), undefined, String(armedReceiver));
  }
});

test("a harness's end that names no process ends the record of the waiter it carries where that record names no process either", () => {
  const noHarness = record({ waiter: waiter.toString(), until: text(30), waiterSince: text(0) });
  const ended = applyBaseline(noHarness, { kind: 'harness-ended', session, at: at(7), waiter });
  assert.deepEqual(ended, { ...noHarness, ended: text(7), baselineChangedAt: text(7) });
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
  assert.deepEqual(applyBaseline(live, { kind: 'harness-ended', session, at: at(7), harness, waiter: newerWaiter }), { ...live, ended: text(7), baselineChangedAt: text(7) });
});

test("a harness's end that names neither a process nor a waiter is refused bad-record, as it is about no record", () => {
  for (const given of [undefined, record({ until: text(30), waiterSince: text(0) })]) {
    assert.throws(() => applyBaseline(given, { kind: 'harness-ended', session, at: at(7) }), refusedAsBadRecord, JSON.stringify(given));
  }
});
