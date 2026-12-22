import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { MemberId } from '../src/member-id.mjs';
import { harnessEndOf, recordHarnessEnd, recordTurnBeside, turnOf } from '../src/receiver/state-door.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { harnessEvent, recordingOf } from './support/values/harness-events.mjs';

/** The session a harness's recorded events name, for a row that takes its session from its event. */
const recordedSession = (harness) => recordingOf(harness, 'Stop').event.session_id;

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const turnFor = (harness, given) => {
  const turn = turnOf(HARNESS_ROWS[harness], given);
  return turn === undefined ? undefined : { kind: turn.kind, session: turn.session.toString() };
};

/** Each row's mapped events as its harness gives them to a door: the event on standard input, and the arguments its door is run with for the event. */
const MAPPED = {
  claude: { arguments: () => ({}), session: recordedSession('claude'), events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended' } },
  codex: { arguments: () => ({}), session: recordedSession('codex'), events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended' } },
  agy: { arguments: (event) => ({ session: 'an-agy-conversation', event }), session: 'an-agy-conversation', events: { PreInvocation: 'turn-started', PostInvocation: 'in-turn', Stop: 'turn-ended' } },
};

test('A26 for each row, each event its map names writes its meaning for the session its row names', () => {
  for (const [harness, { arguments: given, session, events }] of Object.entries(MAPPED)) {
    for (const [name, kind] of Object.entries(events)) {
      assert.deepEqual(turnFor(harness, { input: harnessEvent(harness, name), ...given(name) }), { kind, session }, `${harness} ${name}`);
    }
  }
  const pi = { agent_start: 'turn-started', turn_start: 'in-turn', turn_end: 'in-turn', agent_settled: 'turn-ended' };
  for (const [name, kind] of Object.entries(pi)) assert.deepEqual(turnFor('pi', { input: '', event: name, session: 'a-pi-session' }), { kind, session: 'a-pi-session' }, `pi ${name}`);
});

test('A26 an event its row does not map writes nothing, and needs no session', () => {
  assert.equal(turnFor('claude', { input: harnessEvent('claude', 'SessionStart') }), undefined);
  assert.equal(turnFor('claude', { input: harnessEvent('claude', 'SessionStart', { session_id: undefined }) }), undefined);
  assert.equal(turnFor('agy', { input: harnessEvent('agy', 'PreToolUse'), event: 'PreToolUse' }), undefined);
  assert.equal(turnFor('pi', { input: 'a typed prompt', event: 'input' }), undefined);
  assert.equal(turnFor('pi', { input: 'a typed prompt' }), undefined, 'a pi receiver, which is given no event');
  assert.equal(turnFor('codex', { input: harnessEvent('codex', 'SessionStart') }), undefined, 'a codex receiver, started at its session start');
});

test('a mapped event whose session is not where its row says is refused as a bad invocation', () => {
  assert.throws(() => turnOf(HARNESS_ROWS.claude, { input: harnessEvent('claude', 'Stop', { session_id: undefined }) }), refusedAs('bad-invocation'));
  assert.throws(() => turnOf(HARNESS_ROWS.claude, { input: harnessEvent('claude', 'Stop'), session: recordedSession('claude') }), refusedAs('bad-invocation'));
  assert.throws(() => turnOf(HARNESS_ROWS.codex, { input: harnessEvent('codex', 'Stop', { session_id: undefined }) }), refusedAs('bad-invocation'));
  assert.throws(() => turnOf(HARNESS_ROWS.codex, { input: harnessEvent('codex', 'Stop'), session: recordedSession('codex') }), refusedAs('bad-invocation'));
  assert.throws(() => turnOf(HARNESS_ROWS.pi, { input: '', event: 'agent_start' }), refusedAs('bad-invocation'));
});

const critic = MemberId.parse('run/critic');
const START = msOfTime('2026-12-10T00:00:00.000Z');
const TURN_LEASE = 600_000;

/** A board whose port records each turn event it is given in `calls`, after each opening, or fails with `failure`. */
function boardRecordingTurns({ failure } = {}) {
  const calls = [];
  const recordLayer = async (member, { kind, session, at, turnLease }) => {
    if (failure !== undefined) throw failure;
    calls.push(['recordLayer', member.toString(), kind, session.toString(), at, turnLease]);
  };
  const board = async () => {
    calls.push(['open']);
    return { port: { recordLayer }, timing: { clock: virtualClock(START), leases: { turn: TURN_LEASE } } };
  };
  return { board, calls };
}

test("beside a door's own work, a mapped event is recorded as its turn event, stamped by the board's clock and claiming the board's turn lease", async () => {
  const { board, calls } = boardRecordingTurns();
  const answer = await recordTurnBeside({ board, member: critic, harness: HARNESS_ROWS.codex, given: { input: harnessEvent('codex', 'UserPromptSubmit') } });
  assert.deepEqual([answer, calls], [{}, [['open'], ['recordLayer', 'run/critic', 'turn-started', recordedSession('codex'), START, TURN_LEASE]]]);
});

test("beside a door's own work, an event its row does not map records nothing and opens no board", async () => {
  const { board, calls } = boardRecordingTurns();
  const answer = await recordTurnBeside({ board, member: critic, harness: HARNESS_ROWS.codex, given: { input: harnessEvent('codex', 'SessionStart') } });
  assert.deepEqual([answer, calls], [{}, []]);
});

test("beside a door's own work, a turn event refused for where its session is, or one the board fails to record, is reported as turnFailed and never thrown", async () => {
  const refused = boardRecordingTurns();
  const withoutSession = await recordTurnBeside({ board: refused.board, member: critic, harness: HARNESS_ROWS.codex, given: { input: harnessEvent('codex', 'UserPromptSubmit', { session_id: undefined }) } });
  assert.deepEqual([withoutSession, refused.calls], [{ turnFailed: 'this harness gives its session in its event\'s "session_id", and the event on standard input has none' }, []]);
  const failing = boardRecordingTurns({ failure: new TypeError('disk on fire') });
  const notRecorded = await recordTurnBeside({ board: failing.board, member: critic, harness: HARNESS_ROWS.claude, given: { input: harnessEvent('claude', 'Stop') } });
  assert.deepEqual(notRecorded, { turnFailed: 'disk on fire' });
});

test("an event its row names as its harness's end is that end, for the session the row names, and any other event is none", () => {
  const SessionEnd = harnessEvent('claude', 'SessionEnd');
  assert.deepEqual(JSON.parse(JSON.stringify(harnessEndOf(HARNESS_ROWS.claude, 'SessionEnd', { input: SessionEnd }))), { session: JSON.parse(SessionEnd).session_id });
  assert.equal(harnessEndOf(HARNESS_ROWS.claude, 'SessionEnd', { input: harnessEvent('claude', 'SessionEnd-clear') }), undefined);
  assert.equal(harnessEndOf(HARNESS_ROWS.claude, 'Stop', { input: harnessEvent('claude', 'Stop') }), undefined);
});

const THIS_HARNESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });

/** A board whose port records each baseline event it is given in `calls`, after each opening. */
function boardRecordingBaseline() {
  const calls = [];
  const recordBaseline = async (member, { kind, session, at, harness }) => calls.push(['recordBaseline', member.toString(), kind, session.toString(), at, harness]);
  const board = async () => {
    calls.push(['open']);
    return { port: { recordBaseline }, timing: { clock: virtualClock(START), leases: { turn: TURN_LEASE } } };
  };
  return { board, calls };
}

test("a harness's end is recorded as its harness process's end, the process the door runs in, stamped by the board's clock", async () => {
  const { board, calls } = boardRecordingBaseline();
  const end = harnessEndOf(HARNESS_ROWS.claude, 'SessionEnd', { input: harnessEvent('claude', 'SessionEnd') });
  await recordHarnessEnd({ board, member: critic, end, harnessProcess: async () => THIS_HARNESS });
  assert.deepEqual(calls, [['open'], ['recordBaseline', 'run/critic', 'harness-ended', end.session.toString(), START, THIS_HARNESS]]);
});

test("no harness end, or a harness process the door cannot read, records nothing and opens no board", async () => {
  const { board, calls } = boardRecordingBaseline();
  await recordHarnessEnd({ board, member: critic, end: undefined, harnessProcess: async () => THIS_HARNESS });
  const end = harnessEndOf(HARNESS_ROWS.claude, 'SessionEnd', { input: harnessEvent('claude', 'SessionEnd') });
  await recordHarnessEnd({ board, member: critic, end, harnessProcess: async () => undefined });
  assert.deepEqual(calls, []);
});
