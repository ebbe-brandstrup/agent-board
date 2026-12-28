import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { conversationsUnder, EMPTY_WAKE_RECORD, handedAt, handedIds, handedTo, lastWakeOf, MOST_PROMPTED, parseWakeRecord, serialiseWakeRecord, WAKE_RECORD_CHANGES, withHandOverReleased, withRunStarted, withWake } from '../src/wake-record.mjs';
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

test('A17 a new conversation in the same process is another run, which passes over a message handed to an older one, and is handed it once that run starts anew', () => {
  const p1 = processOf(41);
  const record = handedInProcess(p1);
  const wokenOther = (from, holder = p1) => withWake(from, { session: other, ids: [a], at: at + 1, follows: at, holder }, none);
  assert.deepEqual([[...handedTo(record, other, p1)], wokenOther(record)], [[a], undefined]);
  const takenBack = withRunStarted(record, { session, holder: p1 }, none);
  assert.deepEqual([[...handedTo(takenBack, other, p1)], [...handedTo(wokenOther(takenBack), other, p1)]], [[], [a]]);
  assert.deepEqual([[...handedTo(record, other, processOf(42))], [...handedTo(record, other)]], [[], []], 'a run of another process, and a question that names none');
  assert.notEqual(wokenOther(record, processOf(42)), undefined);
  const released = withHandOverReleased(record, { session, ids: [a], holder: p1 }, none);
  assert.deepEqual([[...handedTo(released, other, p1)], conversationsUnder(released, p1).holding], [[], []], 'one whose hand-over failed');
});

test('the conversations of a process that hold messages are named each with the moment of its last hand-over, and none of another process or of none', () => {
  const p1 = processOf(41);
  const twice = withWake(handedInProcess(p1), { session, ids: [b], at: at + 7, follows: at, holder: p1 }, none);
  assert.deepEqual([p1, processOf(42), undefined].map((process) => conversationsUnder(twice, process).holding), [[{ session: session.toString(), since: at + 7 }], [], []]);
});

const promptedIn = (record, by, holder) => withRunStarted(record, { session: by, holder, keptForItsHolder: true, prompted: true }, none);

test('A17b the conversations of a process are kept in the order they were last prompted, those of one process at a time, and round-trip through serialisation', () => {
  const [p1, p2] = [processOf(41), processOf(42)];
  const orders = (record) => [p1, p2, undefined].map((holder) => conversationsUnder(record, holder).prompted);
  const [one, two] = [session, other].map(String);
  assert.deepEqual(orders(EMPTY_WAKE_RECORD), [[], [], []]);
  const first = withWake(promptedIn(EMPTY_WAKE_RECORD, session, p1), { session, ids: [a], at, holder: p1 }, none);
  assert.deepEqual(orders(first), [[one], [], []]);
  const second = promptedIn(first, other, p1);
  assert.deepEqual(orders(second), [[one, two], [], []]);
  assert.deepEqual(orders(promptedIn(second, session, p1)), [[two, one], [], []]);
  assert.deepEqual(orders(promptedIn(second, session, p2)), [[], [one], []]);
  assert.deepEqual(parseWakeRecord(serialiseWakeRecord(second)), second);
});

test('a process keeps the order of the conversations prompted last alone, as many as the record orders at most', () => {
  const p1 = processOf(41);
  const names = Array.from({ length: MOST_PROMPTED + 2 }, (_, index) => `conversation-${index}`);
  const record = names.reduce((before, name) => promptedIn(before, SessionId.parse(name), p1), EMPTY_WAKE_RECORD);
  assert.deepEqual(conversationsUnder(record, p1).prompted, names.slice(2));
});

test("a receiver's start of a run leaves the order in which conversations were prompted as it was", () => {
  const p1 = processOf(41);
  const prompted = promptedIn(EMPTY_WAKE_RECORD, other, p1);
  assert.deepEqual(conversationsUnder(withRunStarted(prompted, { session, holder: p1, keptForItsHolder: true }, none), p1).prompted, [other.toString()]);
  assert.deepEqual(conversationsUnder(withRunStarted(EMPTY_WAKE_RECORD, { session, holder: p1, keptForItsHolder: true }, none), p1).prompted, []);
  assert.throws(() => withRunStarted(EMPTY_WAKE_RECORD, { session, prompted: true }, none), refusedAsBadRecord);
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
