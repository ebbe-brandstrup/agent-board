import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { applyBaseline, applyLayer } from '../src/member-events.mjs';
import { parseMemberRecord } from '../src/member-record.mjs';
import { stateOf } from '../src/member-state.mjs';
import { session, newer, waiter, newerWaiter, harness, otherHarness, turnLease, text, at, record, attached, alive } from './support/values/member-records.mjs';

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

test("a turn that starts again while its claim is live, as Claude Code's prompt event does when a wake lands inside a busy turn, keeps the turn's start and renews its claim", () => {
  const inTurn = attached({ turn: 'in', turnSince: text(2), turnUntil: text(12) });
  assert.deepEqual(applyLayer(inTurn, { kind: 'turn-started', session, at: at(8), turnLease }), { ...inTurn, turnUntil: text(18), layerChangedAt: text(8) });
});

test('a turn that starts, or an event within a turn, after the last claim lapsed starts the turn from the event', () => {
  const lapsed = attached({ turn: 'in', turnSince: text(2), turnUntil: text(5) });
  for (const kind of ['turn-started', 'in-turn']) {
    assert.deepEqual(applyLayer(lapsed, { kind, session, at: at(8), turnLease }), { ...lapsed, turnSince: text(8), turnUntil: text(18), layerChangedAt: text(8) }, kind);
  }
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
  const renewal = { kind: 'renewed', session, at: at(4), waiter, until: at(9) };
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

test('a layer event that starts a record holds no waiter, whatever the event names', () => {
  for (const kind of ['turn-started', 'in-turn', 'turn-ended']) {
    assert.equal(Object.hasOwn(applyLayer(undefined, { kind, session, at: at(1), turnLease, waiter }), 'waiter'), false, kind);
  }
});

/** Every kind, each as an event at `minutes` that would change `attached()` or a record in a turn, were it not late. */

const everyKind = (minutes) => [
  ['baseline', { kind: 'waiter-armed', session: newer, at: at(minutes), waiter: newerWaiter, replaces: waiter, until: at(50), harness: otherHarness }],
  ['baseline', { kind: 'renewed', session, at: at(minutes), waiter, until: at(50) }],
  ['baseline', { kind: 'waiter-ended', session, at: at(minutes), waiter }],
  ['baseline', { kind: 'harness-ended', session, at: at(minutes), harness }],
  ['baseline', { kind: 'heartbeat', at: at(minutes), until: at(50), harnessLives: 'gone' }],
  ['layer', { kind: 'turn-started', session, at: at(minutes), turnLease }],
  ['layer', { kind: 'in-turn', session, at: at(minutes), turnLease }],
  ['layer', { kind: 'turn-ended', session, at: at(minutes) }],
];

const applying = (layer) => (layer === 'baseline' ? applyBaseline : applyLayer);

test("a turn event earlier than the layer's last change leaves the record, and an event no earlier changes it, as does any event of the baseline", () => {
  const changed = attached({ turn: 'in', turnSince: text(2), turnUntil: text(15), layerChangedAt: text(10) });
  for (const [layer, event] of everyKind(9)) {
    if (layer === 'layer') assert.equal(applyLayer(changed, event), changed, event.kind);
    else assert.notDeepEqual(applyBaseline(changed, event), changed, event.kind);
  }
  for (const [layer, event] of everyKind(10)) assert.notDeepEqual(applying(layer)(changed, event), changed, `${event.kind} at 10`);
});

test("a turn event records its time as the layer's last change, which an event of the baseline keeps and a take does not", () => {
  const given = attached({ layerChangedAt: text(4) });
  for (const [layer, event] of everyKind(10)) {
    const changed = applying(layer)(given, event);
    const kept = changed.session === given.session ? text(4) : undefined;
    assert.equal(changed.layerChangedAt, layer === 'layer' ? text(10) : kept, event.kind);
  }
});

test("a record without the layer's last change reads back, and takes every event", () => {
  const earlier = parseMemberRecord(JSON.stringify(attached()));
  assert.deepEqual(earlier, attached());
  for (const [layer, event] of everyKind(1)) assert.notDeepEqual(applying(layer)(earlier, event), earlier, event.kind);
});

test('a turn start or renewal made again after the turn ended leaves the member listening', () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, until: at(30), harness });
  for (const late of [{ kind: 'turn-started', session, at: at(2), turnLease }, { kind: 'in-turn', session, at: at(3), turnLease }]) {
    const ended = applyLayer(applyLayer(armed, late), { kind: 'turn-ended', session, at: at(4) });
    assert.equal(stateOf(applyLayer(ended, late), alive(5)).state, 'listening', late.kind);
  }
});

test("a turn's end older than the next turn's start leaves the member working", () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, until: at(30), harness });
  const nextTurn = applyLayer(applyLayer(armed, { kind: 'turn-started', session, at: at(2), turnLease }), { kind: 'turn-started', session, at: at(5), turnLease });
  assert.equal(stateOf(applyLayer(nextTurn, { kind: 'turn-ended', session, at: at(4) }), alive(6)).state, 'working');
});

test("an event at the same time as its layer's last change applies, as it does applied again", () => {
  const armed = applyBaseline(undefined, { kind: 'waiter-armed', session, at: at(1), waiter, until: at(30), harness });
  const started = applyLayer(armed, { kind: 'turn-started', session, at: at(2), turnLease });
  const endedAtOnce = applyLayer(started, { kind: 'turn-ended', session, at: at(2) });
  assert.equal(stateOf(endedAtOnce, alive(3)).state, 'listening');
  assert.deepEqual(applyLayer(endedAtOnce, { kind: 'turn-ended', session, at: at(2) }), endedAtOnce);
});

const armedFor = (process, minutes) => ({ kind: 'waiter-armed', session, at: at(minutes), waiter: newerWaiter, replaces: waiter, until: at(minutes + 30), harness: process });
const claimedBy = (process, minutes, kind = 'turn-started') => ({ kind, session, at: at(minutes), turnLease, ...(process === undefined ? {} : { harness: process }) });

test('a turn claims the harness process its event came from, and a turn that ends drops the claim', () => {
  const started = applyLayer(attached(), claimedBy(harness, 2));
  assert.deepEqual(started.turnHarness, harness);
  assert.equal(applyLayer(started, { kind: 'turn-ended', session, at: at(3) }).turnHarness, undefined);
  assert.deepEqual(parseMemberRecord(JSON.stringify(started)), started);
});

test('a turn the taking-up process starts just before its receiver arms is still working once that receiver arms', () => {
  const taken = applyBaseline(applyLayer(attached(), claimedBy(otherHarness, 2)), armedFor(otherHarness, 3));
  assert.deepEqual(stateOf(taken, alive(4)), { state: 'working', since: text(2), waiterAttached: true });
});

test('a turn its process left claimed is over once a receiver of another process arms the session, so the session taken up listens', () => {
  const killedInATurn = applyLayer(attached(), claimedBy(harness, 2));
  const taken = applyBaseline(killedInATurn, armedFor(otherHarness, 3));
  assert.deepEqual(stateOf(taken, alive(4)), { state: 'listening', since: text(3), waiterAttached: true });
});

test('a turn event of the earlier process landing after the session was taken up claims no turn of the process that took it', () => {
  const taken = applyBaseline(attached(), armedFor(otherHarness, 3));
  assert.equal(stateOf(applyLayer(taken, claimedBy(harness, 4, 'in-turn')), alive(5)).state, 'listening');
});

test('a turn event of a process the session is not yet armed for is no turn of the armed one until that process arms', () => {
  const claimed = applyLayer(attached(), claimedBy(otherHarness, 2));
  assert.equal(stateOf(claimed, alive(3)).state, 'listening');
  assert.equal(stateOf(applyBaseline(claimed, armedFor(otherHarness, 3)), alive(4)).state, 'working');
});

test("a turn started while another process's claim is live starts from its own event", () => {
  const theirs = applyLayer(attached({ harness: otherHarness }), claimedBy(harness, 2));
  assert.equal(applyLayer(theirs, claimedBy(otherHarness, 4)).turnSince, text(4));
});

test('a turn whose process could not be read, or on a record that names no process, is taken as the armed one\'s, so the member reads working until the claim lapses', () => {
  const unnamed = applyLayer(attached(), claimedBy(undefined, 2));
  assert.equal(stateOf(applyBaseline(unnamed, armedFor(otherHarness, 3)), alive(4)).state, 'working');
  assert.equal(stateOf(applyLayer(record({ waiter: waiter.toString(), until: text(30), waiterSince: text(0) }), claimedBy(harness, 2)), alive(4)).state, 'working');
  assert.equal(stateOf(applyBaseline(unnamed, armedFor(otherHarness, 3)), alive(12)).state, 'listening');
});

test("a turn's end from another process than the one that claimed the turn leaves that turn working", () => {
  const ours = applyLayer(attached({ harness: otherHarness }), claimedBy(otherHarness, 2));
  const endedElsewhere = applyLayer(ours, { kind: 'turn-ended', session, at: at(3), harness });
  assert.equal(stateOf(endedElsewhere, alive(4)).state, 'working');
  assert.equal(stateOf(applyLayer(ours, { kind: 'turn-ended', session, at: at(3), harness: otherHarness }), alive(4)).state, 'listening');
  assert.equal(stateOf(applyLayer(ours, { kind: 'turn-ended', session, at: at(3) }), alive(4)).state, 'listening');
});
