import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { CLAUDE_HOOK_TIMEOUT_LIMIT_S, HARNESS_ROWS, handOverCommand, harnessRow, promptOf, sessionOf, startsRun } from '../src/receiver/harness-rows.mjs';
import { MAX_TEXT_BYTES } from '../src/text-limit.mjs';
import { SessionId } from '../src/session-id.mjs';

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

test("claude's receiver learns its session from the session id in its event, and pi's, codex's and agy's from --session", () => {
  const event = JSON.stringify({ session_id: 'claude-session', hook_event_name: 'UserPromptSubmit', prompt: '' });
  assert.ok(sessionOf(HARNESS_ROWS.claude, { input: event }).equals(SessionId.parse('claude-session')));
  for (const name of ['pi', 'codex', 'agy']) assert.ok(sessionOf(HARNESS_ROWS[name], { input: '', argument: 'thread-1' }).equals(SessionId.parse('thread-1')), name);
});

test('a receiver with no session identity from where its row says is refused as a bad invocation rather than given one', () => {
  for (const input of ['', '{"prompt":"hi"}', '{"session_id":3}', '{"session_id":"a/b"}', 'not json']) {
    assert.throws(() => sessionOf(HARNESS_ROWS.claude, { input }), refusedAs('bad-invocation'), input);
  }
  assert.throws(() => sessionOf(HARNESS_ROWS.claude, { input: '{"session_id":"s"}', argument: 's' }), refusedAs('bad-invocation'), 'a second source of the session');
  for (const name of ['pi', 'codex', 'agy']) assert.throws(() => sessionOf(HARNESS_ROWS[name], { input: '{"session_id":"s"}' }), refusedAs('bad-invocation'), name);
});

test("claude's receiver starts a new run of its session at a SessionStart whose source is startup, resume or fork, and not at a compaction, which keeps its process, a clear or a prompt", () => {
  const sessionStart = (source) => JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart', source });
  for (const source of ['startup', 'resume', 'fork']) assert.equal(startsRun(HARNESS_ROWS.claude, { input: sessionStart(source) }), true, source);
  for (const source of ['clear', 'compact', 'a source not yet known']) assert.equal(startsRun(HARNESS_ROWS.claude, { input: sessionStart(source) }), false, source);
  assert.equal(startsRun(HARNESS_ROWS.claude, { input: JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'resume' }) }), false);
  assert.equal(startsRun(HARNESS_ROWS.claude, { input: '' }), false);
});

test("pi's receiver starts a new run at a session_start whose reason its extension gives as --session-start, startup, new, resume or fork, and not at a reload, which keeps its process", () => {
  for (const reason of ['startup', 'new', 'resume', 'fork']) assert.equal(startsRun(HARNESS_ROWS.pi, { input: '', sessionStart: reason }), true, reason);
  for (const reason of ['reload', 'a reason not yet known', undefined]) assert.equal(startsRun(HARNESS_ROWS.pi, { input: '', sessionStart: reason }), false, reason);
});

test('a codex thread and an agy conversation are each one run', () => {
  for (const name of ['codex', 'agy']) assert.equal(startsRun(HARNESS_ROWS[name], { input: '' }), false, name);
});

test('--session-start given to a receiver whose row does not take it is refused as a bad invocation', () => {
  const sessionStart = JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart', source: 'startup' });
  assert.throws(() => startsRun(HARNESS_ROWS.claude, { input: sessionStart, sessionStart: 'startup' }), (error) => refusedAs('bad-invocation')(error) && /source/.test(error.message));
  for (const name of ['codex', 'agy']) assert.throws(() => startsRun(HARNESS_ROWS[name], { input: '', sessionStart: 'startup' }), (error) => refusedAs('bad-invocation')(error) && /one run/.test(error.message), name);
});

test("claude's and codex's prompt-side events carry the prompt in their JSON input, and pi's input event is the text itself", async () => {
  const event = JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'the text' });
  assert.equal(await promptOf(HARNESS_ROWS.claude, event), 'the text');
  assert.equal(await promptOf(HARNESS_ROWS.codex, event), 'the text');
  assert.equal(await promptOf(HARNESS_ROWS.pi, 'the text'), 'the text');
});

test("agy's prompt-side event names the transcript its text is read from, and the steps the model call newly showed are that text", async () => {
  const event = JSON.stringify({ hookEventName: 'PostInvocation', transcriptPath: '/t.jsonl', initialNumSteps: 1 });
  const transcript = ['{"step_index":0,"type":"USER_INPUT","content":"typed"}', '{"step_index":1,"type":"SYSTEM_MESSAGE","content":"woken"}'].join('\n');
  const files = [];
  const readFile = async (path) => { files.push(path); return transcript; };
  assert.equal(await promptOf(HARNESS_ROWS.agy, event, { readFile }), 'typed\nwoken');
  assert.deepEqual(files, ['/t.jsonl']);
});

test('a prompt-side event whose input is not what its row reads is refused as a bad invocation', async () => {
  for (const input of ['not json', '[]', '{"prompt":3}']) await assert.rejects(promptOf(HARNESS_ROWS.claude, input), refusedAs('bad-invocation'), input);
});

test('an event that carries no prompt, such as a session starting, has none', async () => {
  assert.equal(await promptOf(HARNESS_ROWS.claude, JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' })), '');
  assert.equal(await promptOf(HARNESS_ROWS.pi, ''), '');
  assert.equal(await promptOf(HARNESS_ROWS.claude, ''), '', 'a receiver started by hand, with nothing on its input');
});

test("claude's and pi's receivers are armed by the session's events and read the event first; codex's and agy's run on their own", () => {
  assert.deepEqual([HARNESS_ROWS.claude.armedByEvents, HARNESS_ROWS.pi.armedByEvents, HARNESS_ROWS.codex.armedByEvents, HARNESS_ROWS.agy.armedByEvents], [true, true, false, false]);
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
