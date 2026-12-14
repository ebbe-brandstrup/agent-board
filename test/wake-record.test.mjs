import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, handedAt, handedIds, handedTo, lastWakeOf, parseWakeRecord, serialiseWakeRecord, WAKE_RECORD_CHANGES, withHandOverReleased, withRunStarted, withWake } from '../src/wake-record.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const [session, other] = [SessionId.parse('the-session'), SessionId.parse('another')];
const [a, b, c] = [BoardId.fresh(systemClock), BoardId.fresh(systemClock), BoardId.fresh(systemClock)].map(String);
const at = msOfTime('2026-12-01T10:00:07.250Z');
const none = new Set();
const refusedAsBadRecord = (error) => error instanceof BoardRefusal && error.code === 'bad-record';

test('a member never woken has no last wake, and no session of it was handed anything', () => {
  assert.equal(lastWakeOf(EMPTY_WAKE_RECORD), undefined);
  assert.deepEqual([...handedTo(EMPTY_WAKE_RECORD, session)], []);
  assert.deepEqual(handedIds(EMPTY_WAKE_RECORD), []);
});

test("a wake is the member's last wake, and its messages are handed to the session's run alone", () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a, b], at }, none);
  assert.equal(lastWakeOf(record), at);
  assert.deepEqual([...handedTo(record, session)].sort(), [a, b].sort());
  assert.deepEqual([...handedTo(record, other)], []);
  assert.deepEqual(handedIds(record).sort(), [a, b].sort());
});

test('a wake holding a message already handed to the run is refused whole, and the same message may be handed to another session', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  assert.equal(withWake(record, { session, ids: [c, a], at: at + 1, follows: at }, none), undefined);
  assert.deepEqual([...handedTo(withWake(record, { session: other, ids: [a], at: at + 1, follows: at }, none), other)], [a]);
});

test('a wake that hands nothing over, as a renewal, is the last wake, and leaves what each run was handed', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  const renewed = withWake(record, { session, ids: [], at: at + 5, follows: at }, none);
  assert.equal(lastWakeOf(renewed), at + 5);
  assert.deepEqual([...handedTo(renewed, session)], [a]);
});

test('a wake, with messages or without, that follows a last wake the record no longer holds, as when another receiver woke the session meanwhile, is refused whole', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  for (const ids of [[b], []]) {
    for (const follows of [undefined, at - 1, at + 1]) assert.equal(withWake(record, { session: other, ids, at: at + 5, follows }, none), undefined, `${ids.length} ${follows}`);
    assert.equal(lastWakeOf(withWake(record, { session: other, ids, at: at + 5, follows: at }, none)), at + 5);
  }
});

test("a new run of a session is handed nothing yet, and the member's other sessions and last wake stay", () => {
  const record = withWake(withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none), { session: other, ids: [b], at: at + 1, follows: at }, none);
  const started = withRunStarted(record, { session }, none);
  assert.deepEqual([[...handedTo(started, session)], [...handedTo(started, other)], lastWakeOf(started)], [[], [b], at + 1]);
});

test("a hand-over released from a run is no longer handed to it, and the run's other hand-overs, the member's other sessions and its last wake stay", () => {
  const record = withWake(withWake(EMPTY_WAKE_RECORD, { session, ids: [a, b], at }, none), { session: other, ids: [a], at: at + 1, follows: at }, none);
  const released = withHandOverReleased(record, { session, ids: [a] }, none);
  assert.deepEqual([[...handedTo(released, session)], [...handedTo(released, other)], lastWakeOf(released)], [[b], [a], at + 1]);
  assert.deepEqual([...handedTo(withHandOverReleased(released, { session, ids: [b] }, none), session)], []);
  assert.deepEqual([...handedTo(record, session)], [a, b]);
});

test('a retried hand-over keeps the moment of its first', () => {
  const first = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  const released = withHandOverReleased(first, { session, ids: [a] }, none);
  assert.deepEqual([...handedAt(released, session)], [[a, at]]);
  const retried = withWake(released, { session, ids: [a, b], at: at + 5, follows: at }, none);
  assert.deepEqual([[...handedTo(retried, session)], [...handedAt(retried, session)]], [[a, b], [[a, at], [b, at + 5]]]);
});

test('a released hand-over is still one the record holds, so its read is asked after and drops it', () => {
  const released = withHandOverReleased(withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none), { session, ids: [a] }, none);
  assert.deepEqual(handedIds(released), [a]);
  assert.deepEqual(handedIds(withWake(released, { session: other, ids: [], at: at + 1, follows: at }, new Set([a]))), []);
});

test("a new run's first hand-over of a message is a moment of its own, whatever an earlier run was handed", () => {
  const started = withRunStarted(withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none), { session }, none);
  assert.deepEqual([...handedAt(withWake(started, { session, ids: [a], at: at + 9, follows: at }, none), session)], [[a, at + 9]]);
});

test('every change refuses, as bad-record, a session that is not a session id and a message id that is not a board id', () => {
  const inputs = { withWake: { ids: [], at }, withRunStarted: {}, withHandOverReleased: { ids: [] } };
  for (const [name, change] of Object.entries(WAKE_RECORD_CHANGES)) {
    assert.throws(() => change(EMPTY_WAKE_RECORD, { ...inputs[name], session: 'the-session' }, none), refusedAsBadRecord, name);
    if ('ids' in inputs[name]) assert.throws(() => change(EMPTY_WAKE_RECORD, { ...inputs[name], session, ids: ['not-an-id'] }, none), refusedAsBadRecord, name);
  }
});

test('every change drops the messages whose read the board holds, from every run', () => {
  const record = withHandOverReleased(withWake(withWake(EMPTY_WAKE_RECORD, { session, ids: [a, b], at }, none), { session: other, ids: [a, c], at: at + 1, follows: at }, none), { session, ids: [b] }, none);
  const unchangedRuns = { withWake: { session: SessionId.parse('a-third'), ids: [], at: at + 2, follows: at + 1 }, withRunStarted: { session: SessionId.parse('a-third') }, withHandOverReleased: { session: SessionId.parse('a-third'), ids: [] } };
  assert.deepEqual(Object.keys(WAKE_RECORD_CHANGES).sort(), Object.keys(unchangedRuns).sort(), 'every change of the record has a case here');
  for (const [name, change] of Object.entries(WAKE_RECORD_CHANGES)) {
    const changed = change(record, unchangedRuns[name], new Set([a, b]));
    assert.deepEqual([[...handedAt(changed, session)], [...handedAt(changed, other)]], [[], [[c, at + 1]]], name);
  }
});

test('a read message handed to the run again is not refused, since its hand-over is gone', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  assert.deepEqual([...handedTo(withWake(record, { session, ids: [a], at: at + 1, follows: at }, new Set([a])), session)], [a]);
});

test('a change leaves the record it was given as it was', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  withWake(record, { session, ids: [b], at: at + 1, follows: at }, new Set([a]));
  withRunStarted(record, { session }, none);
  assert.deepEqual([[...handedTo(record, session)], lastWakeOf(record)], [[a], at]);
});

test('the record is written as JSON naming the last wake and, for each run, each message handed to it, released or not, with the moment of its first hand-over, and read back from that text', () => {
  const text = `{"last":"2026-12-01T10:00:07.250Z","runs":{"the-session":{"${a}":{"state":"handed","since":"2026-12-01T10:00:07.250Z"},"${b}":{"state":"released","since":"2026-12-01T10:00:02.000Z"}},"another":{"${c}":{"state":"handed","since":"2026-12-01T10:00:07.250Z"}}}}`;
  const record = parseWakeRecord(text);
  assert.equal(lastWakeOf(record), at);
  assert.deepEqual([[...handedTo(record, session)], [...handedTo(record, other)]], [[a], [c]]);
  assert.deepEqual([...handedAt(record, session)], [[a, at], [b, msOfTime('2026-12-01T10:00:02.000Z')]]);
  assert.deepEqual(JSON.parse(serialiseWakeRecord(record)), JSON.parse(text));
  assert.deepEqual(JSON.parse(serialiseWakeRecord(EMPTY_WAKE_RECORD)), { runs: {} });
});

test("a record an earlier board wrote, each run a list of the ids it was handed, is read with each handed at the record's last wake", () => {
  const record = parseWakeRecord(`{"last":"2026-12-01T10:00:07.250Z","runs":{"the-session":["${a}","${b}"]}}`);
  assert.deepEqual([[...handedTo(record, session)], [...handedAt(record, session)]], [[a, b], [[a, at], [b, at]]]);
});

test('a wake record the board did not write is refused as bad-record', () => {
  const handedNow = `{"state":"handed","since":"2026-12-01T10:00:07.250Z"}`;
  for (const text of ['not json', '{"last":"yesterday","runs":{}}', '{"runs":{"bad session":{}}}', `{"runs":{"the-session":{"not-an-id":${handedNow}}}}`, '{"runs":{},"extra":1}', '{"runs":[]}',
    `{"runs":{"the-session":{"${a}":{"state":"lost","since":"2026-12-01T10:00:07.250Z"}}}}`, `{"runs":{"the-session":{"${a}":{"state":"handed"}}}}`, `{"runs":{"the-session":["${a}"]}}`]) {
    assert.throws(() => parseWakeRecord(text), refusedAsBadRecord, text);
  }
});
