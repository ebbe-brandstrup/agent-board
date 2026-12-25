import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { claudePrompt, claudeTurns } from '../src/turns/claude.mjs';
import { recordingOf } from './support/values/harness-events.mjs';

const read = (entries) => entries.reduce((reader, entry) => (reader.take(entry), reader), claudeTurns()).turns();
const recorded = (name) => read(recordingOf('claude', name).entries);
const typed = (text) => ({ text, typed: true });
const started = (content, more = {}) => ({ type: 'user', promptId: 'p1', turnOrigin: 'human', origin: { kind: 'human' }, message: { content }, ...more });
const said = (id, text, more = {}) => ({ type: 'assistant', message: { id, content: [{ type: 'text', text }] }, ...more });
const ENDED = { type: 'system', subtype: 'turn_duration' };

test('A41 a Claude Code transcript gives each turn with what a person typed, how it ended and its last reply alone, past an end a hook refused, an interrupt, an error of the model and a compaction', () => {
  assert.deepEqual(recorded('transcript').map(({ prompts, reply, ended }) => [prompts, reply, ended]), [
    [[typed('plain question')], 'reply 1', 'whole'],
    [[typed('refused question')], 'reply 3', 'whole'],
    [[typed('HOLD-UNTIL /home/someone/work/ctl/go')], '', 'cut'],
    [[typed('after the escape')], 'DONE', 'whole'],
    [[typed('please FAIL-TURN')], undefined, 'cut'],
    [[typed('after the failure')], 'reply 4', 'whole'],
  ]);
});

test('A41 a prompt typed while a tool runs joins the turn beside a wake, and one typed during the last text is a turn of its own', () => {
  const turns = recorded('transcript-while-busy');
  assert.deepEqual(turns.map(({ id }) => id), ['6b0844f4-33bc-41a6-986f-af47beb4bbd2', 'f014e76f-807f-44c5-ab3b-e656756976e3', 'bc311f5d-c71d-4754-8155-e7266764859c']);
  assert.deepEqual(turns[0].prompts.map((prompt) => prompt.typed), [true, false, true]);
  assert.equal(turns[0].prompts[2].text, 'Q1b-typed: while busy. When you can, also reply TYPED-MID.');
  assert.deepEqual([turns[2].prompts, turns[2].reply], [[typed('Q1b2-typed. Also reply TYPED-Q.')], '[INFO] Q1b2-typed\nTYPED-Q']);
});

test("a turn whose end is not recorded goes on until the next one starts, and a subagent's entries are none of it", () => {
  const entries = [started('one'), said('m1', 'draft'), said('m9', 'a subagent', { isSidechain: true })];
  assert.deepEqual(read(entries), [{ id: 'p1', prompts: [typed('one')], reply: 'draft', ended: undefined }]);
  assert.equal(read([...entries, started('two', { promptId: 'p2' })])[0].ended, 'cut');
});

test('a turn its user interrupts has ended with the entry that says so, before any other turn starts', () => {
  assert.equal(read([started('one'), { type: 'user', interruptedMessageId: 'm1', message: { content: '[Request interrupted by user]' } }])[0].ended, 'cut');
});

test('a prompt aborted before any answer, which Claude Code puts back into the editor, belongs to the turn it is sent in again, and an earlier turn rewound to is kept', () => {
  const [one, again] = [started('one', { parentUuid: null }), started('one and more', { promptId: 'p2', parentUuid: null })];
  assert.deepEqual(read([one, again, said('m1', 'done'), ENDED]), [{ id: 'p2', prompts: [typed('one and more')], reply: 'done', ended: 'whole' }]);
  assert.deepEqual(read([one, said('m1', 'done'), ENDED, again]).map(({ id }) => id), ['p1', 'p2']);
  assert.deepEqual(read([one, { ...again, parentUuid: 'u1' }]).map(({ id, ended }) => [id, ended]), [['p1', 'cut'], ['p2', undefined]]);
});

test('the reply is the whole text of the last message, and none where that message is without text', () => {
  assert.equal(read([started('one'), said('m1', 'first'), said('m2', 'a'), said('m2', 'b'), ENDED])[0].reply, 'a\nb');
  assert.equal(read([started('one'), said('m1', 'first'), { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use' }] } }, ENDED])[0].reply, '');
});

test('a turn the agent goes on with after an error of the model has not ended', () => {
  const entries = [started('one'), said('e1', 'API Error', { isApiErrorMessage: true }), said('m1', 'done')];
  assert.deepEqual([read(entries)[0].ended, read([...entries, ENDED])[0].reply], [undefined, 'done']);
});

test('a prompt is what was typed: a paste without the tags around it, and a command by its name and arguments', () => {
  assert.equal(claudePrompt('\n\n<pasted_content id="178e">\nline 0\nline 1\n</pasted_content id="178e">\n'), 'line 0\nline 1');
  assert.equal(claudePrompt('see\n\n<pasted_content id="1">\na\n</pasted_content id="1">\nand\n\n<pasted_content id="2">\nb\n</pasted_content id="2">\n'), 'see\na\nand\nb');
  assert.equal(claudePrompt('<command-message>probecmd</command-message>\n<command-name>/probecmd</command-name>\n<command-args>xyz</command-args>'), '/probecmd xyz');
  assert.equal(claudePrompt(' plain\n'), ' plain\n');
});
