import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed, framedIds } from '../src/receiver/frame.mjs';
import { transcriptWindow, typedPrompts } from '../src/receiver/transcript.mjs';
import { systemClock } from '../src/system-clock.mjs';

const critic = MemberId.parse('run/critic');
const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: MemberId.parse('run/builder'), thread: id, text, verifiedBy: 'credential' };
};

/** Steps in the shape agy writes them: an index, a type, and the content the model saw where there is any. */
const step = (step_index, type, content) => ({ step_index, source: type === 'PLANNER_RESPONSE' ? 'MODEL' : 'SYSTEM', type, status: 'DONE', ...(content === undefined ? {} : { content }) });
const userInput = (index, content = 'hello') => step(index, 'USER_INPUT', content);
const response = (index, content) => step(index, 'PLANNER_RESPONSE', content);
const systemMessage = (index, content) => step(index, 'SYSTEM_MESSAGE', content);
const transcriptOf = (steps) => steps.map((each) => `${JSON.stringify(each)}\n`).join('');
const idsIn = (text) => framedIds(text).map(String);
/** What agy shows the model of a wake: the frame, its line ends written as a terminal writes them. */
const asAgyCarries = (message) => `<SYSTEM_MESSAGE>\r\n${framed(message, { reader: critic }).replaceAll('\n', '\r\n')}\r\n</SYSTEM_MESSAGE>`;

test('the window holds only the steps after the last model response before the call', () => {
  const [seen, newlyShown] = [messageSaying('shown to an earlier call'), messageSaying('shown to this call')];
  const transcript = transcriptOf([
    userInput(0),
    response(1),
    systemMessage(2, asAgyCarries(seen)),
    response(3, 'noted'),
    systemMessage(4, asAgyCarries(newlyShown)),
    response(5, 'on it'),
  ]);
  const window = transcriptWindow({ initialNumSteps: 4 }, transcript);
  assert.deepEqual(idsIn(window), [newlyShown.id.toString()]);
});

test("the window holds a step agy injected at the call's first index", () => {
  const injected = messageSaying('injected at the first index');
  const transcript = transcriptOf([userInput(0), response(1, 'armed'), systemMessage(2, asAgyCarries(injected)), response(3, 'seen')]);
  assert.deepEqual(idsIn(transcriptWindow({ initialNumSteps: 2 }, transcript)), [injected.id.toString()]);
});

test('the window holds a step injected before the count, between the previous response and the call', () => {
  const [earlier, injected] = [messageSaying('an earlier call'), messageSaying('injected before the count')];
  const transcript = transcriptOf([
    userInput(0),
    response(1, 'armed'),
    systemMessage(2, asAgyCarries(earlier)),
    response(3, 'ok'),
    systemMessage(4, asAgyCarries(injected)),
    step(5, 'GENERIC', 'a tool result'),
    response(6, 'seen'),
  ]);
  assert.deepEqual(idsIn(transcriptWindow({ initialNumSteps: 6 }, transcript)), [injected.id.toString()]);
});

test('the window is every step where no model response precedes the call', () => {
  const [first, second] = [messageSaying('typed first'), messageSaying('then injected')];
  const transcript = transcriptOf([userInput(0, asAgyCarries(first)), systemMessage(1, asAgyCarries(second)), response(2, 'ok')]);
  assert.deepEqual(idsIn(transcriptWindow({ initialNumSteps: 2 }, transcript)), [first.id.toString(), second.id.toString()]);
});

test('a model response that only calls tools, with no content or an empty one, adds nothing to the window and does not end it', () => {
  const injected = messageSaying('after a response that only called a tool');
  const transcript = transcriptOf([userInput(0), response(1), response(2, ''), systemMessage(3, asAgyCarries(injected)), response(4)]);
  assert.deepEqual(idsIn(transcriptWindow({ initialNumSteps: 3 }, transcript)), [injected.id.toString()]);
});

test('the window keeps the \\r\\n line ends agy shows the model, so a frame in it is still found', () => {
  const message = messageSaying('two\nlines');
  const window = transcriptWindow({ initialNumSteps: 1 }, transcriptOf([userInput(0), systemMessage(1, asAgyCarries(message))]));
  assert.ok(window.includes('\r\n'), JSON.stringify(window));
  assert.deepEqual(idsIn(window), [message.id.toString()]);
});

test('an empty transcript gives no text, and a final line end is not a step', () => {
  assert.equal(transcriptWindow({ initialNumSteps: 0 }, ''), '');
  assert.equal(transcriptWindow({ initialNumSteps: 1 }, transcriptOf([userInput(0, 'only')])), 'only');
});

test('a transcript line that is not a step is refused as a bad invocation', () => {
  const valid = JSON.stringify(userInput(0));
  const notSteps = ['', 'not json', '[]', '{"type":"USER_INPUT"}', '{"step_index":"1","type":"USER_INPUT"}', '{"step_index":1}', '{"step_index":1,"type":"USER_INPUT","content":3}'];
  for (const line of notSteps) {
    assert.throws(() => transcriptWindow({ initialNumSteps: 1 }, `${valid}\n${line}\n${valid}\n`), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation', JSON.stringify(line));
  }
});

test('an event whose initialNumSteps is not a count of steps is refused as a bad invocation', () => {
  for (const initialNumSteps of [undefined, '3', -1, 1.5, null]) {
    assert.throws(() => transcriptWindow({ initialNumSteps }, ''), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation', String(initialNumSteps));
  }
});

test('typedPrompts counts the prompts a person typed, the steps of type USER_INPUT, and nothing agy injected', () => {
  const lines = [
    { step_index: 0, type: 'USER_INPUT', content: 'first' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok' },
    { step_index: 2, type: 'SYSTEM_MESSAGE', content: 'a wake' },
    { step_index: 3, type: 'USER_INPUT', content: 'second' },
  ].map((step) => JSON.stringify(step)).join('\n');
  assert.deepEqual([typedPrompts(''), typedPrompts(`${lines}\n`)], [0, 2]);
});
