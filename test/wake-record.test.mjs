import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, handedAt, handedIds, handedTo, isRunSuperseded, lastWakeOf, parseWakeRecord, serialiseWakeRecord, WAKE_RECORD_CHANGES, withHandOverReleased, withRunStarted, withWake } from '../src/wake-record.mjs';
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

const processOf = (pid, startedAt = '1798059838.207102') => ({ host: 'a-host', pid, startedAt });
const handedInProcess = (process) => withWake(EMPTY_WAKE_RECORD, { session, ids: [a], at, holder: process }, none);
const keptFor = (process) => ({ session, holder: process, keptForItsHolder: true });

test('A15 a run kept for its process refuses a second wake of the same message under that live process, keeps its hand-overs across restarts in that process, and hands the message again under a new process', () => {
  const p1 = processOf(41);
  const p2 = processOf(42);
  const handed = handedInProcess(p1);
  assert.deepEqual([...handedTo(withRunStarted(handed, keptFor(p1), none), session, p1)], [a]);
  assert.equal(withWake(handed, { session, ids: [a], at: at + 1, follows: at, holder: p1 }, none), undefined);
  const taken = withRunStarted(handed, keptFor(p2), none);
  assert.deepEqual([...handedTo(taken, session, p2)], []);
  const handedAgain = withWake(taken, { session, ids: [a], at: at + 1, follows: at, holder: p2 }, none);
  assert.deepEqual([...handedTo(handedAgain, session, p2)], [a]);
  assert.deepEqual([...handedTo(withRunStarted(handedAgain, keptFor(p2), none), session, p2)], [a]);
});

test('A16 a process id used again by a process started later is another process, and starts a new run', () => {
  assert.deepEqual([...handedTo(withRunStarted(handedInProcess(processOf(41)), keptFor(processOf(41, '1798059999.000001')), none), session)], []);
});

test('A17 a new conversation in the same process is another run, handed nothing yet, and accepts the same message', () => {
  const p1 = processOf(41);
  const record = handedInProcess(p1);
  assert.deepEqual([...handedTo(record, other, p1)], []);
  const wokenOther = withWake(record, { session: other, ids: [a], at: at + 1, follows: at, holder: p1 }, none);
  assert.deepEqual([...handedTo(wokenOther, other, p1)], [a]);
});

test('A17b isRunSuperseded reports true for an older conversation once a newer conversation starts under the same process, false for the newest or another process or no holder, and newest round-trips through serialisation', () => {
  const p1 = processOf(41);
  const p2 = processOf(42);
  const first = withRunStarted(EMPTY_WAKE_RECORD, { session, holder: p1, keptForItsHolder: true, newestOfItsProcess: true }, none);
  assert.equal(isRunSuperseded(first, session, p1), false);
  assert.equal(isRunSuperseded(first, session, undefined), false);

  const wokenFirst = withWake(first, { session, ids: [a], at, holder: p1 }, none);
  assert.equal(isRunSuperseded(wokenFirst, session, p1), false);

  const second = withRunStarted(wokenFirst, { session: other, holder: p1, keptForItsHolder: true, newestOfItsProcess: true }, none);
  assert.equal(isRunSuperseded(second, session, p1), true);
  assert.equal(isRunSuperseded(second, other, p1), false);
  assert.equal(isRunSuperseded(second, session, p2), false);
  assert.equal(isRunSuperseded(second, session, undefined), false);

  const restarted = withRunStarted(second, { session, holder: p1, keptForItsHolder: true, newestOfItsProcess: true }, none);
  assert.equal(isRunSuperseded(restarted, session, p1), false);
  assert.equal(isRunSuperseded(restarted, other, p1), true);

  const otherProcess = withRunStarted(wokenFirst, { session: other, holder: p2, keptForItsHolder: true, newestOfItsProcess: true }, none);
  assert.equal(isRunSuperseded(otherProcess, session, p1), false);
  assert.equal(isRunSuperseded(otherProcess, other, p2), false);
  const bothWoken = withWake(otherProcess, { session: other, ids: [a], at: at + 1, follows: at, holder: p2 }, none);
  assert.deepEqual([[...handedTo(bothWoken, session, p1)], [...handedTo(bothWoken, other, p2)]], [[a], [a]]);
  assert.equal(withWake(bothWoken, { session, ids: [a], at: at + 2, follows: at + 1, holder: p1 }, none), undefined);
  assert.equal(withWake(bothWoken, { session: other, ids: [a], at: at + 2, follows: at + 1, holder: p2 }, none), undefined);

  const roundTripped = parseWakeRecord(serialiseWakeRecord(second));
  assert.deepEqual(roundTripped, second);
  assert.equal(isRunSuperseded(roundTripped, session, p1), true);
  assert.equal(isRunSuperseded(roundTripped, other, p1), false);
  assert.throws(() => isRunSuperseded(EMPTY_WAKE_RECORD, 'the-session', undefined), refusedAsBadRecord);
});

test("a receiver's start of a run leaves the newest conversation of its process as it was, so one started late in a conversation another has superseded supersedes nothing", () => {
  const p1 = processOf(41);
  const newest = withRunStarted(EMPTY_WAKE_RECORD, { session: other, holder: p1, keptForItsHolder: true, newestOfItsProcess: true }, none);
  const startedLate = withRunStarted(newest, { session, holder: p1, keptForItsHolder: true }, none);
  assert.deepEqual([isRunSuperseded(startedLate, session, p1), isRunSuperseded(startedLate, other, p1)], [true, false]);
  assert.equal(isRunSuperseded(withRunStarted(EMPTY_WAKE_RECORD, { session, holder: p1, keptForItsHolder: true }, none), other, p1), false, 'where no conversation of the process is said to be the newest');
  assert.throws(() => withRunStarted(EMPTY_WAKE_RECORD, { session, newestOfItsProcess: true }, none), refusedAsBadRecord);
});

test('a run kept for its holder names the process holding it: one started so with none is refused as bad-record, and a run no process was named for, as a row that keeps none leaves it, starts anew', () => {
  assert.throws(() => withRunStarted(handedInProcess(processOf(41)), keptFor(undefined), none), refusedAsBadRecord);
  assert.deepEqual([...handedTo(withRunStarted(handedInProcess(undefined), keptFor(processOf(41)), none), session)], []);
});

test("a run started without being kept for its holder starts anew whatever process holds it, as a row's event or argument says", () => {
  assert.deepEqual([...handedTo(withRunStarted(handedInProcess(processOf(41)), { session, holder: processOf(41) }, none), session)], []);
});

test('a wake naming another process than the one holding the run hands into a run started anew, so what a receiver of an earlier process committed after the session was taken up is handed again', () => {
  const taken = withRunStarted(handedInProcess(processOf(41)), keptFor(processOf(42)), none);
  const late = withWake(taken, { session, ids: [b], at: at + 1, follows: at, holder: processOf(41) }, none);
  assert.deepEqual([...handedTo(late, session)], [b]);
  assert.deepEqual([...handedTo(withWake(late, { session, ids: [c], at: at + 2, follows: at + 1, holder: processOf(42) }, none), session)], [c]);
  assert.deepEqual([...handedTo(withRunStarted(late, keptFor(processOf(42)), none), session)], []);
});

test('a run another process holds is nothing handed to the run as this process holds it, to every reader and change, while one no process holds, or read for no process, is read whole', () => {
  const held = handedInProcess(processOf(41));
  const asHeldBy = (record, process) => [[...handedTo(record, session, process)], [...handedAt(record, session, process).keys()]];
  assert.deepEqual(asHeldBy(held, processOf(42)), [[], []]);
  assert.deepEqual([asHeldBy(held, processOf(41)), asHeldBy(held, undefined), asHeldBy(handedInProcess(undefined), processOf(42))], [[[a], [a]], [[a], [a]], [[a], [a]]]);
  const releasedByAnother = withHandOverReleased(held, { session, ids: [a], holder: processOf(42) }, none);
  assert.deepEqual(asHeldBy(releasedByAnother, processOf(41)), [[a], [a]]);
  const adopted = withWake(handedInProcess(undefined), { session, ids: [b], at: at + 1, follows: at, holder: processOf(42) }, none);
  assert.deepEqual(asHeldBy(adopted, processOf(42))[0].sort(), [a, b].sort());
});

test("the process holding a session's run is written with the record and read back, and another session's run and holder stay when a run starts", () => {
  const record = withWake(handedInProcess(processOf(41)), { session: other, ids: [b], at: at + 1, follows: at, holder: processOf(7) }, none);
  const started = withRunStarted(record, { session: other, holder: processOf(7), keptForItsHolder: true }, none);
  assert.deepEqual(JSON.parse(serialiseWakeRecord(started)).holders, { 'the-session': processOf(41), another: processOf(7) });
  assert.deepEqual([...handedTo(withRunStarted(parseWakeRecord(serialiseWakeRecord(started)), keptFor(processOf(41)), none), session)], [a]);
});

test('a run started, or one whose every message is read, leaves no holder and no run', () => {
  const started = withRunStarted(EMPTY_WAKE_RECORD, keptFor(processOf(41)), none);
  const read = withRunStarted(withWake(handedInProcess(processOf(41)), { session: other, ids: [b], at: at + 1, follows: at, holder: processOf(7) }, none), { session: other }, new Set([a]));
  assert.deepEqual(JSON.parse(serialiseWakeRecord(started)), { runs: {} });
  assert.deepEqual(JSON.parse(serialiseWakeRecord(read)), { last: JSON.parse(serialiseWakeRecord(read)).last, runs: {} });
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

test('a wake record the board did not write is refused as bad-record', () => {
  const handedNow = `{"state":"handed","since":"2026-12-01T10:00:07.250Z"}`;
  for (const text of ['not json', '{"last":"yesterday","runs":{}}', '{"runs":{"bad session":{}}}', `{"runs":{"the-session":{"not-an-id":${handedNow}}}}`, '{"runs":{},"extra":1}', '{"runs":[]}', '{"runs":{},"holders":{"bad session":{"host":"h","pid":1,"startedAt":"1"}}}', '{"runs":{},"holders":{"the-session":{"host":"h","pid":"1","startedAt":"1"}}}',
    '{"runs":{},"newest":[]}', '{"runs":{},"newest":{"":"the-session"}}', '{"runs":{},"newest":{"k":"bad session"}}', '{"runs":{},"newest":{"k":123}}',
    `{"runs":{"the-session":{"${a}":{"state":"lost","since":"2026-12-01T10:00:07.250Z"}}}}`, `{"runs":{"the-session":{"${a}":{"state":"handed"}}}}`, `{"runs":{"the-session":["${a}"]}}`, `{"last":"2026-12-01T10:00:07.250Z","runs":{"the-session":["${a}","${b}"]}}`]) {
    assert.throws(() => parseWakeRecord(text), refusedAsBadRecord, text);
  }
});
