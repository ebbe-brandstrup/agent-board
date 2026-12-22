import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { isPromptEvent, promptOf } from '../src/receiver/prompts.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
/** pi's recorded user message_start, its message's content replaced by `content`. */
const piMessage = (content, role = 'user') => harnessEvent('pi', 'message_start', { message: { role, content, timestamp: 1 } });

test("claude's and codex's prompt-side events carry the prompt in their JSON input", async () => {
  const event = JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'the text' });
  assert.equal(await promptOf(HARNESS_ROWS.claude, event), 'the text');
  assert.equal(await promptOf(HARNESS_ROWS.codex, event), 'the text');
});

test("pi's prompt is the text of the user's message as it enters the conversation, its text parts one to a line", async () => {
  assert.equal(await promptOf(HARNESS_ROWS.pi, harnessEvent('pi', 'message_start')), 'Reply with just: one');
  assert.equal(await promptOf(HARNESS_ROWS.pi, piMessage([{ type: 'text', text: 'first' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'text', text: 'second' }])), 'first\nsecond');
});

test("a pi user message whose content is a string is that string", async () => {
  assert.equal(await promptOf(HARNESS_ROWS.pi, piMessage('said plainly')), 'said plainly');
});

test("a pi message of any role but the user's, such as the system prompt pi 1.10.0 enters first, is no prompt: it arms no receiver and carries no text", async () => {
  const assistant = piMessage([{ type: 'text', text: 'the model said this' }], 'assistant');
  assert.deepEqual([isPromptEvent(HARNESS_ROWS.pi, assistant), await promptOf(HARNESS_ROWS.pi, assistant)], [false, '']);
  const system = harnessEvent('pi', 'message_start-system');
  assert.deepEqual([isPromptEvent(HARNESS_ROWS.pi, system), await promptOf(HARNESS_ROWS.pi, system)], [false, '']);
  assert.equal(isPromptEvent(HARNESS_ROWS.pi, harnessEvent('pi', 'message_start')), true);
});

test('every event a door runs the receiver on is a prompt-side event for a row that reads its prompt from JSON or a transcript', () => {
  for (const name of ['claude', 'codex', 'agy']) assert.equal(isPromptEvent(HARNESS_ROWS[name], JSON.stringify({ hook_event_name: 'SessionStart' })), true, name);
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
  for (const input of ['not json', piMessage(3), piMessage([{ type: 'text', text: 3 }])]) await assert.rejects(promptOf(HARNESS_ROWS.pi, input), refusedAs('bad-invocation'), input);
});

test('an event that carries no prompt, such as a session starting, has none', async () => {
  assert.equal(await promptOf(HARNESS_ROWS.claude, JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' })), '');
  assert.equal(await promptOf(HARNESS_ROWS.pi, ''), '', "pi's session_start receiver, given nothing on its input");
  assert.equal(await promptOf(HARNESS_ROWS.claude, ''), '', 'a receiver started by hand, with nothing on its input');
});
