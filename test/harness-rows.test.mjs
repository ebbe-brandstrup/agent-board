import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { RECEIVER_WAIT_MS } from '../src/agy/receiver-command.mjs';
import { CAPABILITIES, CLAUDE_HOOK_TIMEOUT_LIMIT_S, HARNESS_ROWS, MECHANISM_KINDS, endsHarness, eventNameOf, handOverCommand, harnessRow, meaningOf, receiverReadsEvent, requireEventName, runsInBackground, runStartOf, sessionOf, stateDoorReadsEvent } from '../src/receiver/harness-rows.mjs';
import { MAX_TEXT_BYTES } from '../src/text-limit.mjs';
import { SessionId } from '../src/session-id.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test('a row is found by its harness name, and a name with no row is refused as a bad invocation naming the rows', () => {
  assert.equal(harnessRow('claude'), HARNESS_ROWS.claude);
  assert.throws(() => harnessRow('emacs'), (error) => refusedAs('bad-invocation')(error) && /claude, pi, codex/.test(error.message));
  assert.throws(() => harnessRow('toString'), refusedAs('bad-invocation'));
});

test('claude hands a message over by exiting 2 with the framed text on standard error', () => {
  assert.deepEqual(HARNESS_ROWS.claude.handOver, { by: 'exit', stream: 'stderr', status: 2 });
});

test("pi hands a message over by exiting 0 with the framed text in its output, for the extension's follow-up message", () => {
  assert.deepEqual(HARNESS_ROWS.pi.handOver, { by: 'exit', stream: 'stdout', status: 0 });
});

test("agy hands a message over by exiting 0 with the framed text alone on standard output, which agy shows its model as a system message", () => {
  assert.deepEqual(HARNESS_ROWS.agy.handOver, { by: 'exit', stream: 'stdout-alone', status: 0 });
});

test('codex hands a message over by queueing it on its session with codex queue', () => {
  assert.deepEqual(handOverCommand(HARNESS_ROWS.codex, { session: SessionId.parse('abc-123'), text: 'Message …\nhi' }), ['codex', 'queue', '--thread', 'abc-123', '--message', 'Message …\nhi']);
});

test("claude's and codex's doors learn their session from the session id in their event, pi's from --session, and agy's from ANTIGRAVITY_SOURCE_METADATA", () => {
  const event = JSON.stringify({ session_id: 'claude-session', hook_event_name: 'UserPromptSubmit', prompt: '' });
  assert.ok(sessionOf(HARNESS_ROWS.claude, { input: event }).equals(SessionId.parse('claude-session')));
  assert.ok(sessionOf(HARNESS_ROWS.codex, { input: JSON.stringify({ session_id: 'codex-thread', hook_event_name: 'SessionStart', source: 'startup' }) }).equals(SessionId.parse('codex-thread')));
  assert.ok(sessionOf(HARNESS_ROWS.pi, { input: '', argument: 'thread-1' }).equals(SessionId.parse('thread-1')));
  assert.ok(sessionOf(HARNESS_ROWS.agy, { input: '', env: { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'conv-1' }) } }).equals(SessionId.parse('conv-1')));
});

test('A28 a session read from a named environment variable JSON field succeeds when valid and refuses missing variable, malformed JSON, absent or non-string field, invalid id, or --session passed alongside', () => {
  assert.deepEqual(HARNESS_ROWS.agy.session, { from: 'environment', name: 'ANTIGRAVITY_SOURCE_METADATA', field: 'conversationId' });
  const validEnv = { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'conv-abc-123', rootConversationId: 'conv-abc-123' }) };
  assert.ok(sessionOf(HARNESS_ROWS.agy, { input: '', env: validEnv }).equals(SessionId.parse('conv-abc-123')));

  for (const env of [
    undefined,
    {},
    { ANTIGRAVITY_SOURCE_METADATA: '' },
    { ANTIGRAVITY_SOURCE_METADATA: 'not json' },
    { ANTIGRAVITY_SOURCE_METADATA: '[]' },
    { ANTIGRAVITY_SOURCE_METADATA: 'null' },
    { ANTIGRAVITY_SOURCE_METADATA: '{}' },
    { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 42 }) },
    { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'bad/session' }) },
  ]) {
    assert.throws(() => sessionOf(HARNESS_ROWS.agy, { input: '', env }), refusedAs('bad-invocation'), JSON.stringify(env));
  }
  assert.throws(
    () => sessionOf(HARNESS_ROWS.agy, { input: '', argument: 'conv-abc-123', env: validEnv }),
    refusedAs('bad-invocation'),
    'agy refuses --session alongside environment source',
  );
});

test('A30 sessionOf refuses an unknown session from kind as a bad invocation', () => {
  for (const from of ['unknown', 'toString', '__proto__', undefined]) {
    assert.throws(
      () => sessionOf({ ...HARNESS_ROWS.agy, session: { from } }, { input: '' }),
      refusedAs('bad-invocation'),
      String(from),
    );
  }
});

test('a receiver with no session identity from where its row says is refused as a bad invocation rather than given one', () => {
  for (const name of ['claude', 'codex']) {
    for (const input of ['', '{"prompt":"hi"}', '{"session_id":3}', '{"session_id":"a/b"}', 'not json']) {
      assert.throws(() => sessionOf(HARNESS_ROWS[name], { input }), refusedAs('bad-invocation'), `${name} ${input}`);
    }
    assert.throws(() => sessionOf(HARNESS_ROWS[name], { input: '{"session_id":"s"}', argument: 's' }), refusedAs('bad-invocation'), `${name}: a second source of the session`);
  }
  assert.throws(() => sessionOf(HARNESS_ROWS.pi, { input: '{"session_id":"s"}' }), refusedAs('bad-invocation'), 'pi');
  assert.throws(() => sessionOf(HARNESS_ROWS.agy, { input: '{"session_id":"s"}', env: {} }), refusedAs('bad-invocation'), 'agy');
});

const NEW_RUN = { keptForItsHolder: false };

test("claude's receiver starts a new run of its session at a SessionStart whose source is startup, resume or fork, and not at a compaction, which keeps its process, a clear or a prompt", () => {
  const sessionStart = (source) => JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart', source });
  for (const source of ['startup', 'resume', 'fork']) assert.deepEqual(runStartOf(HARNESS_ROWS.claude, { input: sessionStart(source) }), NEW_RUN, source);
  for (const source of ['clear', 'compact', 'a source not yet known']) assert.equal(runStartOf(HARNESS_ROWS.claude, { input: sessionStart(source) }), undefined, source);
  assert.equal(runStartOf(HARNESS_ROWS.claude, { input: JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'resume' }) }), undefined);
  assert.equal(runStartOf(HARNESS_ROWS.claude, { input: '' }), undefined);
});

test("pi's receiver starts a new run at a session_start whose reason its extension gives as --session-start, startup, new, resume or fork, and not at a reload, which keeps its process", () => {
  for (const reason of ['startup', 'new', 'resume', 'fork']) assert.deepEqual(runStartOf(HARNESS_ROWS.pi, { input: '', sessionStart: reason }), NEW_RUN, reason);
  for (const reason of ['reload', 'a reason not yet known', undefined]) assert.equal(runStartOf(HARNESS_ROWS.pi, { input: '', sessionStart: reason }), undefined, reason);
});

test('a codex thread is one run, whatever process holds it', () => {
  assert.equal(runStartOf(HARNESS_ROWS.codex, { input: '' }), undefined);
});

test("every agy receiver starts its session's run kept for the agy process it runs under, so the run is the process", () => {
  assert.deepEqual(runStartOf(HARNESS_ROWS.agy, { input: '' }), { keptForItsHolder: true });
});

test('--session-start given to a receiver whose row does not take it is refused as a bad invocation', () => {
  const sessionStart = JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart', source: 'startup' });
  assert.throws(() => runStartOf(HARNESS_ROWS.claude, { input: sessionStart, sessionStart: 'startup' }), (error) => refusedAs('bad-invocation')(error) && /source/.test(error.message));
  for (const name of ['codex', 'agy']) assert.throws(() => runStartOf(HARNESS_ROWS[name], { input: '', sessionStart: 'startup' }), (error) => refusedAs('bad-invocation')(error) && /one run/.test(error.message), name);
});

test('A18 runStartOf refuses an unknown, prototype, or missing run from kind as a bad invocation', () => {
  for (const from of ['unknown', 'toString', '__proto__', undefined]) {
    assert.throws(
      () => runStartOf({ ...HARNESS_ROWS.agy, run: { from } }, { input: '' }),
      refusedAs('bad-invocation'),
      String(from),
    );
  }
  assert.throws(() => runStartOf({ ...HARNESS_ROWS.agy, run: undefined }, { input: '' }), refusedAs('bad-invocation'));
});

test("claude's receivers are armed by the session's events and read the event first; pi's, codex's and agy's read nothing, pi's reads coming from its model's answered requests", () => {
  assert.deepEqual([HARNESS_ROWS.claude.armedByEvents, HARNESS_ROWS.pi.armedByEvents, HARNESS_ROWS.codex.armedByEvents, HARNESS_ROWS.agy.armedByEvents], [true, false, false, false]);
});

test('codex queue takes a message in one argument, so its row carries at most what one argument may hold on Linux, less a margin', () => {
  assert.equal(HARNESS_ROWS.codex.maxBytes, 100_000);
  assert.ok(HARNESS_ROWS.codex.maxBytes < 128 * 1024);
});

test("claude hands a message over in the text of a blocking error, so its row carries at most the 50,000 characters Claude Code keeps of one, far below the 8 MiB past which it drops a hook's standard error", () => {
  assert.equal(HARNESS_ROWS.claude.maxBytes, 50_000);
});

test("agy keeps ten thousand bytes of a command's output whole, each line end written as two bytes by its terminal, so its row carries at most 9,500 bytes counted so, and every other row counts a line end as one", () => {
  assert.deepEqual([HARNESS_ROWS.agy.maxBytes, HARNESS_ROWS.agy.lineEndBytes], [9_500, 2]);
  assert.deepEqual(['claude', 'pi', 'codex'].map((name) => HARNESS_ROWS[name].lineEndBytes), [1, 1, 1]);
});

test("pi's follow-up message has no limit of its own that was measured, so its row carries at most the board's largest message", () => {
  assert.equal(HARNESS_ROWS.pi.maxBytes, MAX_TEXT_BYTES);
});

test("claude ends an asyncRewake hook at its timeout, at most 2,147,483 seconds before its timer overflows and kills the hook at once, so its receiver waits at most a minute less than that, and the others' wait without a limit", () => {
  assert.equal(CLAUDE_HOOK_TIMEOUT_LIMIT_S, 2_147_483);
  assert.ok(CLAUDE_HOOK_TIMEOUT_LIMIT_S * 1000 <= 2 ** 31 - 1, 'the hook timeout the recipe gives fits the timer Claude Code sets from it');
  assert.equal(HARNESS_ROWS.claude.longestWait, (CLAUDE_HOOK_TIMEOUT_LIMIT_S - 60) * 1000);
  assert.deepEqual([HARNESS_ROWS.pi.longestWait, HARNESS_ROWS.codex.longestWait, HARNESS_ROWS.agy.longestWait], [Infinity, Infinity, Infinity]);
});

test("agy shows its model a command's output twice where it printed within the call's wait and ended after it, so its receiver wakes nobody until twice the wait its agent is told to give, and the others' wake at once", () => {
  assert.equal(RECEIVER_WAIT_MS, 500);
  assert.equal(HARNESS_ROWS.agy.earliestWake, 1000);
  assert.deepEqual([HARNESS_ROWS.claude.earliestWake, HARNESS_ROWS.pi.earliestWake, HARNESS_ROWS.codex.earliestWake], [0, 0, 0]);
});

test('A26 an event a row does not map means nothing, whatever its name', () => {
  const unmapped = { claude: ['SessionStart', 'SessionEnd', 'PreCompact', 'stop'], pi: ['session_start', 'input', 'session_shutdown', 'Stop'], codex: ['SessionStart', 'PostCompact'], agy: ['PreToolUse', 'PostToolUse', 'SessionStart'] };
  for (const [name, events] of Object.entries(unmapped)) {
    for (const event of [...events, 'toString', '__proto__', 'hasOwnProperty', undefined]) assert.equal(meaningOf(HARNESS_ROWS[name], event), undefined, `${name} ${event}`);
  }
});

test("claude's and codex's events are named in their hook_event_name, and pi's and agy's by their door, as --event", () => {
  assert.equal(eventNameOf(HARNESS_ROWS.claude, { input: JSON.stringify({ session_id: 's', hook_event_name: 'Stop' }) }), 'Stop');
  assert.equal(eventNameOf(HARNESS_ROWS.codex, { input: JSON.stringify({ hook_event_name: 'PreToolUse' }) }), 'PreToolUse');
  assert.equal(eventNameOf(HARNESS_ROWS.agy, { input: JSON.stringify({ hookEventName: 'Stop' }), argument: 'PreInvocation' }), 'PreInvocation');
  assert.equal(eventNameOf(HARNESS_ROWS.pi, { input: '', argument: 'agent_start' }), 'agent_start');
});

test('an event that names itself nowhere its row looks has no name, and --event given to a row that names its events in the event is refused as a bad invocation', () => {
  for (const input of ['', 'not json', '[]', '{"hook_event_name":3}', '{"hookEventName":"Stop"}']) assert.equal(eventNameOf(HARNESS_ROWS.claude, { input }), undefined, input);
  assert.equal(eventNameOf(HARNESS_ROWS.pi, { input: '' }), undefined);
  for (const name of ['claude', 'codex']) {
    assert.throws(() => eventNameOf(HARNESS_ROWS[name], { input: '', argument: 'Stop' }), (error) => refusedAs('bad-invocation')(error) && /--event/.test(error.message), name);
  }
});

test("a state door reads its event from standard input where its row names the event, its session or its end's reason there, and reads nothing for agy, which takes its event from --event and its session from ANTIGRAVITY_SOURCE_METADATA", () => {
  assert.deepEqual(['claude', 'codex', 'agy', 'pi'].map((name) => stateDoorReadsEvent(HARNESS_ROWS[name])), [true, true, false, true]);
  assert.equal(stateDoorReadsEvent({ ...HARNESS_ROWS.agy, session: { from: 'event', field: 'session_id' } }), true, 'a row that names only its session in the event');
  assert.equal(stateDoorReadsEvent({ ...HARNESS_ROWS.agy, ends: HARNESS_ROWS.pi.ends }), true, "a row that names only its end's reason in the event");
});

test("a receiver reads the event that starts it from standard input where the session's events arm it or its row takes anything from the event, and reads nothing for pi (arguments) or agy (environment and arguments)", () => {
  assert.deepEqual(['claude', 'codex', 'agy', 'pi'].map((name) => receiverReadsEvent(HARNESS_ROWS[name])), [true, true, false, false]);
  const fromTheEvent = { session: { from: 'event', field: 'session_id' }, run: { from: 'event', field: 'source', starts: ['startup'] }, eventName: { from: 'event', field: 'hookEventName' } };
  for (const [field, source] of Object.entries(fromTheEvent)) assert.equal(receiverReadsEvent({ ...HARNESS_ROWS.agy, [field]: source }), true, `an agy row whose ${field} comes from the event`);
});

test('an event that must be named and is not is refused as a bad invocation saying where its row looks for the name', () => {
  assert.equal(requireEventName(HARNESS_ROWS.claude, { input: JSON.stringify({ hook_event_name: 'Stop' }) }), 'Stop');
  assert.throws(() => requireEventName(HARNESS_ROWS.claude, { input: '{}' }), (error) => refusedAs('bad-invocation')(error) && /hook_event_name/.test(error.message));
  assert.throws(() => requireEventName(HARNESS_ROWS.agy, { input: JSON.stringify({ hookEventName: 'Stop' }) }), (error) => refusedAs('bad-invocation')(error) && /--event/.test(error.message));
  assert.throws(() => requireEventName(HARNESS_ROWS.pi, { input: '' }), (error) => refusedAs('bad-invocation')(error) && /--event/.test(error.message));
});

test("claude runs no receiver in the background in print mode, which its hooks' environment names by CLAUDE_CODE_ENTRYPOINT=sdk-cli, and does in an interactive session, named cli, and with the variable unset", () => {
  assert.equal(runsInBackground(HARNESS_ROWS.claude, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), false);
  for (const env of [{ CLAUDE_CODE_ENTRYPOINT: 'cli' }, {}]) assert.equal(runsInBackground(HARNESS_ROWS.claude, env), true, JSON.stringify(env));
});

test('a claude session whose entrypoint was never measured, such as one an SDK drives, runs no receiver beside it', () => {
  for (const entrypoint of ['sdk-ts', 'sdk-py', 'an-entrypoint-nobody-measured']) assert.equal(runsInBackground(HARNESS_ROWS.claude, { CLAUDE_CODE_ENTRYPOINT: entrypoint }), false, entrypoint);
});

test('every other row runs its receiver beside its session whatever the environment says', () => {
  for (const name of ['pi', 'codex', 'agy']) assert.equal(runsInBackground(HARNESS_ROWS[name], { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), true, name);
});

test("claude's SessionEnd ends its harness process for the reasons measured to end it, /exit's and a closed window's or a signal's, and not for clear, after which the process goes on", () => {
  const ends = (recording, fields) => endsHarness(HARNESS_ROWS.claude, 'SessionEnd', harnessEvent('claude', recording, fields));
  assert.deepEqual([ends('SessionEnd'), ends('SessionEnd', { reason: 'other' }), ends('SessionEnd-clear')], [true, true, false]);
});

test("a claude SessionEnd whose reason was never measured, or that gives none, ends nothing, so the member reads deaf rather than offline while its process may run on", () => {
  for (const reason of ['resume', 'logout', 'a-reason-nobody-measured', undefined]) assert.equal(endsHarness(HARNESS_ROWS.claude, 'SessionEnd', harnessEvent('claude', 'SessionEnd', { reason })), false, String(reason));
});

test("an event a row does not name as its harness's end ends nothing, and a row with no end event ends on none of its events", () => {
  assert.equal(endsHarness(HARNESS_ROWS.claude, 'Stop', harnessEvent('claude', 'Stop')), false);
  assert.equal(endsHarness(HARNESS_ROWS.pi, 'agent_settled', harnessEvent('pi', 'agent_settled')), false);
  for (const [name, event] of [['agy', 'Stop'], ['codex', 'Stop']]) assert.equal(endsHarness(HARNESS_ROWS[name], event, harnessEvent(name, event)), false, name);
});

test("pi's session_shutdown ends its harness process as pi quits, and not for /reload, after which the process goes on", () => {
  assert.deepEqual([endsHarness(HARNESS_ROWS.pi, 'session_shutdown', harnessEvent('pi', 'session_shutdown')), endsHarness(HARNESS_ROWS.pi, 'session_shutdown', harnessEvent('pi', 'session_shutdown-reload'))], [true, false]);
});

test("a pi session_shutdown for another session command, a reason never measured, or none, ends nothing, so the member reads deaf rather than offline while its process may run on", () => {
  for (const reason of ['new', 'resume', 'fork', 'a-reason-nobody-measured', undefined]) assert.equal(endsHarness(HARNESS_ROWS.pi, 'session_shutdown', harnessEvent('pi', 'session_shutdown', { reason })), false, String(reason));
});

test("codex waits on the hook that starts its receiver, so the receiver goes on detached; claude's asyncRewake hook, pi's extension and agy's background command leave theirs running beside the session", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(HARNESS_ROWS).map(([name, { hook }]) => [name, hook.waits])), { claude: false, pi: false, codex: true, agy: false });
});

test("Claude Code's and Codex's doors tell their user by a systemMessage, the way both show a hook's message; pi's and agy's print their value", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(HARNESS_ROWS).map(([name, { hook }]) => [name, hook.output])), { claude: 'systemMessage', pi: 'value', codex: 'systemMessage', agy: 'value' });
});

test("a harness that waits on its hooks hands over by a command, the one way a receiver started apart from its hook reaches its session", () => {
  for (const [name, row] of Object.entries(HARNESS_ROWS).filter(([, { hook }]) => hook.waits)) assert.equal(row.handOver.by, 'command', name);
});

test('A2 A3 every harness row states every capability in CAPABILITIES with a mechanism kind in MECHANISM_KINDS and proofs, or not offered with a reason', () => {
  assert.deepEqual(MECHANISM_KINDS, ['events', 'instructed', 'stated', 'launch-rules']);
  assert.deepEqual(CAPABILITIES, [
    'woken-idle',
    'woken-busy',
    'read-settled',
    'event-answer-composed',
    'reachable-at-start',
    'reachable-on-resume',
    'bare-idle-launch',
    'bare-idle-resume',
    'told-identity',
    'replying-without-approval',
    'run-known',
    'session-end-known',
    'owners-conversation-kept',
  ]);
  for (const [name, row] of Object.entries(HARNESS_ROWS)) {
    for (const cap of CAPABILITIES) {
      const entry = row.capabilities?.[cap];
      assert.ok(entry && typeof entry === 'object', `${name} states ${cap}`);
      if (entry.offered === false) {
        assert.ok(typeof entry.reason === 'string' && entry.reason.trim().length > 0, `${name} ${cap} reason`);
      } else {
        assert.ok(MECHANISM_KINDS.includes(entry.kind), `${name} ${cap} kind ${entry.kind}`);
        assert.ok(Array.isArray(entry.proofs) && entry.proofs.length > 0 && entry.proofs.every((p) => typeof p === 'string' && p.trim().length > 0), `${name} ${cap} proofs`);
      }
    }
  }
});
