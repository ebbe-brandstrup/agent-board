import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { agyTurns } from '../src/turns/agy.mjs';
import { begunByAPrompt, withTurnBegun } from '../src/agy/turn-starts.mjs';
import { MAX_KEPT } from '../src/turn-record.mjs';
import { recordingOf } from './support/values/harness-events.mjs';

const read = (entries) => entries.reduce((reader, entry) => (reader.take(entry), reader), agyTurns()).turns();
const typed = (text) => ({ text, typed: true });
const startsAt = (...starts) => ({ starts, conversation: 'c' });
const step = (index, type, content, more = {}) => ({ step_index: index, type, status: 'DONE', content, ...more });
const asked = (index, text) => step(index, 'USER_INPUT', `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: now.\n</ADDITIONAL_METADATA>`);
const answered = (index, text) => step(index, 'PLANNER_RESPONSE', text);
const calls = (index) => step(index, 'PLANNER_RESPONSE', undefined, { tool_calls: [{ name: 'run_command' }] });
const told = (index, text) => step(index, 'SYSTEM_MESSAGE', `<SYSTEM_MESSAGE>\n${text}\n</SYSTEM_MESSAGE>`);
const idleAt = (steps) => ({ idleAt: steps });
const shape = (turns) => turns.map(({ prompts, reply, ended }) => [prompts, reply, ended]);

test('A41 an agy transcript and where its turns began give each turn with what a person typed, how it ended and its last reply alone, past an end a hook refused, an interrupt, an error of the model and a compaction, which is no message', () => {
  assert.deepEqual(shape(read([...recordingOf('agy', 'transcript').entries, startsAt(0, 2, 4, 8, 11, 13, 15), idleAt(19)])), [
    [[typed('hello')], 'reply 1', 'whole'],
    [[typed('plain question')], 'reply 2', 'whole'],
    [[typed('refused question')], 'reply 4', 'whole'],
    [[typed('HOLD-UNTIL /home/someone/work/ctl/go')], undefined, 'cut'],
    [[typed('after the escape')], 'reply 5', 'whole'],
    [[typed('please FAIL-TURN')], undefined, 'cut'],
    [[typed('after the failure')], 'reply 6', 'whole'],
  ]);
});

test('A41 a prompt after a tool joins the turn it was sent into, and begins one where agy began one, as after an abort', () => {
  const steps = [asked(0, 'one'), calls(1), step(2, 'GENERIC', 'the output'), asked(3, 'two'), answered(4, 'done'), idleAt(5)];
  assert.deepEqual(shape(read([startsAt(0), ...steps])), [[[typed('one'), typed('two')], 'done', 'whole']]);
  assert.deepEqual(shape(read([startsAt(0, 3), ...steps])), [[[typed('one')], undefined, 'cut'], [[typed('two')], 'done', 'whole']]);
});

test('the last turn has ended once agy is idle with every step of it, and not by an idleness from before its steps, or before it began', () => {
  const steps = [startsAt(0), asked(0, 'one'), answered(1, 'done')];
  assert.equal(read(steps)[0].ended, undefined);
  assert.equal(read([...steps, idleAt(1)])[0].ended, undefined);
  assert.equal(read([...steps, idleAt(2)])[0].ended, 'whole');
  assert.equal(read([startsAt(0), asked(0, 'one'), calls(1), idleAt(2)])[0].ended, 'cut');
  assert.deepEqual(read([...steps, startsAt(0, 2), idleAt(2)]).map(({ id, ended }) => [id, ended]), [['c/0', 'whole'], ['c/2', undefined]]);
});

test('what agy tells its model begins a turn where agy began one, as a wake does, at the first step from its start, and joins the turn that goes on otherwise; what a hook adds is none', () => {
  const turns = read([startsAt(0, 4), asked(0, 'one'), calls(1), told(2, 'in the turn'), answered(3, 'a'), told(5, 'a wake'), answered(6, 'b')]);
  assert.deepEqual(turns.map(({ id, prompts, reply }) => [id, prompts.length, reply]), [['c/0', 2, 'a'], ['c/4', 1, 'b']]);
  assert.deepEqual([turns[1].prompts[0].typed, turns[1].prompts[0].text.includes('a wake')], [false, true]);
  assert.deepEqual(shape(read([startsAt(0), asked(0, 'one'), { ...told(1, 'what a hook adds'), source: 'SYSTEM_SDK' }, answered(2, 'a')])), [[[typed('one')], 'a', undefined]]);
});

test('turns that begin at the same step of two conversations have names of their own', () => {
  const [one, other] = ['one', 'other'].map((conversation) => read([{ starts: [0], conversation }, asked(0, 'hello')])[0].id);
  assert.notEqual(one, other);
});

test('what came before the first start known is of no turn', () => {
  assert.deepEqual(read([startsAt(2), asked(0, 'one'), answered(1, 'a'), asked(2, 'two')]).map(({ id }) => id), ['c/2']);
});

test("a turn begins with what was typed since the last one began, and with the step to come where nothing typed ends the transcript", () => {
  assert.deepEqual(withTurnBegun([], [asked(0, 'one')]), [0]);
  assert.deepEqual(withTurnBegun([0], [asked(0, 'one'), answered(1, 'a'), asked(2, 'two'), asked(3, 'three')]), [0, 2]);
  assert.deepEqual(withTurnBegun([0], [asked(0, 'one'), answered(1, 'a')]), [0, 2]);
  assert.deepEqual(withTurnBegun([0], [asked(0, 'one that failed')]), [0, 1]);
  assert.deepEqual(withTurnBegun([0], [asked(0, 'one that failed'), asked(2, 'two')]), [0, 2]);
  assert.equal(withTurnBegun(Array.from({ length: MAX_KEPT }, (_, index) => index), [answered(MAX_KEPT, 'a')]).length, MAX_KEPT);
});

test("A25 a turn is begun by a prompt where one was typed since the last turn began and nothing but a hook's words follows it, and by none where a background command's end began it, after an answer, a compaction or a turn its user aborted", () => {
  const byAHook = { ...told(1, 'your member brief'), source: 'SYSTEM_SDK' };
  const compacted = [asked(2, '/compact'), step(3, 'CHECKPOINT', 'summarised')];
  const begun = {
    'the first prompt': [[], [asked(0, 'one')]],
    "the first prompt, with a hook's words after it": [[], [asked(0, 'one'), byAHook]],
    'a prompt after an answer': [[0], [asked(0, 'one'), answered(1, 'done'), asked(2, 'two')]],
    'a prompt after an aborted one': [[0], [asked(0, 'one'), asked(1, 'two')]],
  };
  const notBegun = {
    'an answered turn': [[0], [asked(0, 'one'), answered(1, 'done')]],
    'an aborted prompt': [[0], [asked(0, 'one')]],
    'a compaction': [[0], [asked(0, 'one'), answered(1, 'done'), ...compacted]],
    'an empty transcript': [[], []],
  };
  for (const [after, [starts, steps]] of Object.entries(begun)) assert.equal(begunByAPrompt(starts, steps), true, after);
  for (const [after, [starts, steps]] of Object.entries(notBegun)) assert.equal(begunByAPrompt(starts, steps), false, after);
});

test("a conversation's first turn begins with the prompt typed, though a hook's words at the session's start follow it", () => {
  assert.deepEqual(withTurnBegun([], [asked(0, 'one'), { ...told(1, 'your member brief'), source: 'SYSTEM_SDK' }]), [0]);
});
