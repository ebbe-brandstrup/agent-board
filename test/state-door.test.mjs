import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { MemberId } from '../src/member-id.mjs';
import { endsTurn, harnessEndOf, recordHarnessEnd, recordTurn, recordTurnBeside, turnOf } from '../src/receiver/state-door.mjs';
import { applyLayer } from '../src/member-events.mjs';
import { runCommand, runSingleCommand } from '../src/command.mjs';
import { withRetirement } from '../src/member-state.mjs';
import { STATE } from '../src/receiver/commands.mjs';
import { SessionId } from '../src/session-id.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { harnessEvent, recordingOf } from './support/values/harness-events.mjs';

/** The session a harness's recorded events name, for a row that takes its session from its event. */
const recordedSession = (harness) => recordingOf(harness, 'Stop').event.session_id;

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const turnFor = (harness, given) => {
  const turn = turnOf(HARNESS_ROWS[harness], given);
  return turn === undefined ? undefined : { kind: turn.kind, session: turn.session.toString() };
};

/** Each row's mapped events as its harness gives them to a door: the event on standard input, the arguments its door is run with for the event, and the session it names. */
const MAPPED = {
  claude: { arguments: () => ({}), session: (event) => recordingOf('claude', event).event.session_id, events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended', StopFailure: 'turn-ended' } },
  codex: { arguments: () => ({}), session: (event) => recordingOf('codex', event).event.session_id, events: { UserPromptSubmit: 'turn-started', PreToolUse: 'in-turn', PostToolUse: 'in-turn', Stop: 'turn-ended', Interrupt: 'turn-ended' } },
  agy: { arguments: (event) => ({ event, env: { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'an-agy-conversation' }) } }), session: () => 'an-agy-conversation', events: { PreInvocation: 'turn-started', PostInvocation: 'in-turn', Stop: 'turn-ended' } },
};

test('A26 for each row, each event its map names writes its meaning for the session its row names', () => {
  for (const [harness, { arguments: given, session, events }] of Object.entries(MAPPED)) {
    for (const [name, kind] of Object.entries(events)) {
      assert.deepEqual(turnFor(harness, { input: harnessEvent(harness, name), ...given(name) }), { kind, session: session(name) }, `${harness} ${name}`);
    }
  }
  const pi = { agent_start: 'turn-started', turn_start: 'in-turn', agent_settled: 'turn-ended' };
  for (const [name, kind] of Object.entries(pi)) assert.deepEqual(turnFor('pi', { input: '', event: name, session: 'a-pi-session' }), { kind, session: 'a-pi-session' }, `pi ${name}`);
});

test("an event its row maps to the turn's end is the turn's end, wherever the row names it, and needs no session to be one; any other event is not", () => {
  assert.equal(endsTurn(HARNESS_ROWS.pi, { input: '', event: 'agent_settled' }), true, 'pi agent_settled');
  for (const name of ['Stop', 'Interrupt']) assert.equal(endsTurn(HARNESS_ROWS.codex, { input: harnessEvent('codex', name, { session_id: undefined }) }), true, `codex ${name}`);
  for (const event of ['agent_start', 'turn_end', 'message_start', undefined]) assert.equal(endsTurn(HARNESS_ROWS.pi, { input: '', event }), false, `pi ${event}`);
  assert.equal(endsTurn(HARNESS_ROWS.claude, { input: harnessEvent('claude', 'UserPromptSubmit') }), false, 'claude UserPromptSubmit');
  assert.throws(() => endsTurn(HARNESS_ROWS.claude, { input: harnessEvent('claude', 'Stop'), event: 'Stop' }), refusedAs('bad-invocation'), '--event given to a row that names its events in the event');
});

test('A26 an event its row does not map writes nothing, and needs no session', () => {
  assert.equal(turnFor('claude', { input: harnessEvent('claude', 'SessionStart') }), undefined);
  assert.equal(turnFor('pi', { input: '', event: 'turn_end', session: 'a-pi-session' }), undefined, "pi's turn_end, which pi runs straight before the turn_start of the next model call");
  assert.equal(turnFor('claude', { input: harnessEvent('claude', 'SessionStart', { session_id: undefined }) }), undefined);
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
  assert.throws(() => turnOf(HARNESS_ROWS.agy, { input: '', event: 'PreInvocation', env: {} }), refusedAs('bad-invocation'));
  assert.throws(() => turnOf(HARNESS_ROWS.agy, { input: '', event: 'PreInvocation', session: 'an-agy-conversation', env: { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'an-agy-conversation' }) } }), refusedAs('bad-invocation'));
});

const critic = MemberId.parse('run/critic');
const START = msOfTime('2026-12-10T00:00:00.000Z');
const TURN_LEASE = 600_000;

/** A board whose port records each turn event it is given in `calls`, after each opening, or fails with `failure`. */
function boardRecordingTurns({ failure } = {}) {
  const calls = [];
  const recordLayer = async (member, { kind, session, at, turnLease, harness }) => {
    if (failure !== undefined) throw failure;
    calls.push(['recordLayer', member.toString(), kind, session.toString(), at, turnLease, ...(harness === undefined ? [] : [harness])]);
  };
  const board = async () => {
    calls.push(['open']);
    return { port: { recordLayer }, timing: { clock: virtualClock(START), leases: { turn: TURN_LEASE } } };
  };
  return { board, calls };
}

/** When the harness made an event, as its door gives it: earlier than the board's clock reads once the door has opened the board. */
const MADE = START - 120;

test("beside a door's own work, a mapped event is recorded as its turn event, at the time the door says it was made, whatever the board's clock reads, and claiming the board's turn lease", async () => {
  const { board, calls } = boardRecordingTurns();
  const answer = await recordTurnBeside({ board, member: critic, harness: HARNESS_ROWS.codex, given: { input: harnessEvent('codex', 'UserPromptSubmit') }, at: MADE });
  assert.deepEqual([answer, calls], [{}, [['open'], ['recordLayer', 'run/critic', 'turn-started', recordedSession('codex'), MADE, TURN_LEASE]]]);
});

test('board-state records the turn event its harness event means at the time the event was made, which its process gives, claimed by the harness process it runs under, and prints the state', async () => {
  const { board, calls } = boardRecordingTurns();
  const port = { ...(await board()).port, memberState: async () => ({ state: 'working' }), successorOf: async () => undefined };
  const claude = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
  const io = { env: {}, clock: virtualClock(), board, port: async () => port, readStdin: async () => harnessEvent('claude', 'PreToolUse'), eventTime: async () => MADE, harnessProcess: async () => claude };
  const { exitCode, value } = await runSingleCommand('board-state', STATE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual([exitCode, value, calls.slice(1)], [0, { state: 'working' }, [['open'], ['recordLayer', 'run/critic', 'in-turn', recordedSession('claude'), MADE, TURN_LEASE, claude]]]);
});

test('A55 board-state prints a retired member as board state does', async () => {
  const { board } = boardRecordingTurns();
  const [critic, lead] = ['run/critic', 'run/lead'].map((id) => MemberId.parse(id));
  const port = { ...(await board()).port, memberState: async () => ({ state: 'working', means: 'of the state' }), successorOf: async () => lead };
  const io = { env: {}, clock: virtualClock(), board, port: async () => port, readStdin: async () => harnessEvent('claude', 'PreToolUse'), eventTime: async () => MADE, harnessProcess: async () => undefined };
  const { value } = await runSingleCommand('board-state', STATE, ['--as', 'run/critic', '--harness', 'claude'], io);
  assert.deepEqual(value, withRetirement({ state: 'working' }, { member: critic, successor: lead }));
  assert.deepEqual({ version: 1, ...value }, (await runCommand(['state', 'run/critic'], io)).value);
});

/** A board whose port applies each layer event to one record (`applyLayer`), as a board's port does, its clock reading `reads` once a door opens it. */
function boardKeepingTheLayer(held, reads) {
  const recordLayer = async (_member, event) => {
    held.record = applyLayer(held.record, event);
  };
  return async () => ({ port: { recordLayer }, timing: { clock: virtualClock(reads), leases: { turn: TURN_LEASE } } });
}

/**
 * A turn's end, and a prompt made earlier in that turn whose door opened the board later, when the
 * board's clock read later, as Claude Code's prompt event for a hand-over runs beside the turn's end.
 */
const PROMPT = { turn: 'turn-started', made: START + 650, reads: START + 770 };
const END = { turn: 'turn-ended', made: START + 670, reads: START + 750 };
const AT_TURN_START = { turn: 'turn-started', made: START, reads: START + 100 };

for (const [order, landing] of [['the prompt first', [PROMPT, END]], ['the end first', [END, PROMPT]]]) {
  test(`a turn ends at its end event, each event recorded at the time it was made, though the prompt made before the end opened the board after it, whichever write lands first: ${order}`, async () => {
    const held = {};
    const session = recordedSession('claude');
    const record = ({ turn, made, reads }) => recordTurn({ board: boardKeepingTheLayer(held, reads), member: critic, turn: { kind: turn, session: SessionId.parse(session) }, at: made });
    await record(AT_TURN_START);
    for (const event of landing) await record(event);
    assert.deepEqual([held.record.turn, held.record.turnSince], ['out', timeText(END.made)]);
  });
}

test("beside a door's own work, an event its row does not map records nothing and opens no board", async () => {
  const { board, calls } = boardRecordingTurns();
  const answer = await recordTurnBeside({ board, member: critic, harness: HARNESS_ROWS.codex, given: { input: harnessEvent('codex', 'SessionStart') }, at: MADE });
  assert.deepEqual([answer, calls], [{}, []]);
});

test("beside a door's own work, a turn event refused for where its session is, or one the board fails to record, is reported as turnFailed and never thrown", async () => {
  const refused = boardRecordingTurns();
  const withoutSession = await recordTurnBeside({ board: refused.board, member: critic, harness: HARNESS_ROWS.codex, given: { input: harnessEvent('codex', 'UserPromptSubmit', { session_id: undefined }) }, at: MADE });
  assert.deepEqual([withoutSession, refused.calls], [{ turnFailed: 'this harness gives its session in its event\'s "session_id", and the event on standard input has none' }, []]);
  const failing = boardRecordingTurns({ failure: new TypeError('disk on fire') });
  const notRecorded = await recordTurnBeside({ board: failing.board, member: critic, harness: HARNESS_ROWS.claude, given: { input: harnessEvent('claude', 'Stop') }, at: MADE });
  assert.deepEqual(notRecorded, { turnFailed: 'disk on fire' });
});

test("beside a door's own work, a supplied turn value or thunk is recorded, explicit undefined records nothing without calling turnOf, and a throwing thunk is reported as turnFailed", async () => {
  const session = SessionId.parse('agy-conv-1');
  const direct = boardRecordingTurns();
  assert.deepEqual(
    await recordTurnBeside({ board: direct.board, member: critic, turn: { kind: 'turn-started', session }, at: MADE }),
    {},
  );
  assert.deepEqual(direct.calls, [['open'], ['recordLayer', 'run/critic', 'turn-started', 'agy-conv-1', MADE, TURN_LEASE]]);

  const thunked = boardRecordingTurns();
  assert.deepEqual(
    await recordTurnBeside({ board: thunked.board, member: critic, turn: () => ({ kind: 'in-turn', session }), at: MADE }),
    {},
  );
  assert.deepEqual(thunked.calls, [['open'], ['recordLayer', 'run/critic', 'in-turn', 'agy-conv-1', MADE, TURN_LEASE]]);

  const explicitUndefined = boardRecordingTurns();
  assert.deepEqual(
    await recordTurnBeside({ board: explicitUndefined.board, member: critic, turn: undefined, at: MADE }),
    {},
  );
  assert.deepEqual(explicitUndefined.calls, []);

  const thunkUndefined = boardRecordingTurns();
  assert.deepEqual(
    await recordTurnBeside({ board: thunkUndefined.board, member: critic, turn: () => undefined, at: MADE }),
    {},
  );
  assert.deepEqual(thunkUndefined.calls, []);

  const throwing = boardRecordingTurns();
  assert.deepEqual(
    await recordTurnBeside({ board: throwing.board, member: critic, turn: () => { throw new BoardRefusal('bad-invocation', 'bad session'); }, at: MADE }),
    { turnFailed: 'bad session' },
  );
  assert.deepEqual(throwing.calls, []);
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
