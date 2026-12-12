import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, handedIds, handedTo, lastWakeOf, parseWakeRecord, serialiseWakeRecord, withRunStarted, withWake } from '../src/wake-record.mjs';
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
  const started = withRunStarted(record, session, none);
  assert.deepEqual([[...handedTo(started, session)], [...handedTo(started, other)], lastWakeOf(started)], [[], [b], at + 1]);
});

test('every change drops the messages whose read the board holds, from every run', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a, b], at }, none);
  const next = withWake(record, { session: other, ids: [c], at: at + 1, follows: at }, new Set([a, b]));
  assert.deepEqual([[...handedTo(next, session)], [...handedTo(next, other)]], [[], [c]]);
  assert.deepEqual(handedIds(withRunStarted(next, other, new Set([c]))), []);
});

test('a read message handed to the run again is not refused, since its hand-over is gone', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  assert.deepEqual([...handedTo(withWake(record, { session, ids: [a], at: at + 1, follows: at }, new Set([a])), session)], [a]);
});

test('a change leaves the record it was given as it was', () => {
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at }, none);
  withWake(record, { session, ids: [b], at: at + 1, follows: at }, new Set([a]));
  withRunStarted(record, session, none);
  assert.deepEqual([[...handedTo(record, session)], lastWakeOf(record)], [[a], at]);
});

test('the record is written as JSON naming the last wake and each run, and read back from that text', () => {
  const text = `{"last":"2026-12-01T10:00:07.250Z","runs":{"the-session":["${a}","${b}"],"another":["${c}"]}}`;
  const record = parseWakeRecord(text);
  assert.equal(lastWakeOf(record), at);
  assert.deepEqual([[...handedTo(record, session)], [...handedTo(record, other)]], [[a, b], [c]]);
  assert.deepEqual(JSON.parse(serialiseWakeRecord(record)), JSON.parse(text));
  assert.deepEqual(JSON.parse(serialiseWakeRecord(EMPTY_WAKE_RECORD)), { runs: {} });
});

test('a wake record the board did not write is refused as bad-record', () => {
  for (const text of ['not json', '{"last":"yesterday","runs":{}}', '{"runs":{"bad session":[]}}', `{"runs":{"the-session":["not-an-id"]}}`, '{"runs":{},"extra":1}', '{"runs":[]}']) {
    assert.throws(() => parseWakeRecord(text), refusedAsBadRecord, text);
  }
});
