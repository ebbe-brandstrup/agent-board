import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed, framedIds } from '../src/receiver/frame.mjs';
import { shownToTheModel, timesPrompted } from '../src/receiver/transcript.mjs';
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

const status = (each, value) => ({ ...each, status: value });
const genericStep = (index, content) => step(index, 'GENERIC', content);
const idsShown = (shown) => idsIn(shown.text);

test("what a call showed the model is every step from the first the board has not been told it read up to the call's own response, and the board is told it read up to that response once its reads are answered", () => {
  const [seen, newlyShown, toolResult] = [messageSaying('read after an earlier call'), messageSaying('shown to this call'), messageSaying("in this call's tool result")];
  const transcript = transcriptOf([
    userInput(0),
    response(1),
    systemMessage(2, asAgyCarries(seen)),
    response(3, 'noted'),
    systemMessage(4, asAgyCarries(newlyShown)),
    response(5),
    genericStep(6, asAgyCarries(toolResult)),
  ]);
  const shown = shownToTheModel({ initialNumSteps: 5 }, transcript, 3);
  assert.deepEqual([idsShown(shown), shown.readThrough], [[newlyShown.id.toString()], 5]);
});

test("a tool's result written after the call's response, before its hook runs, is not shown by that call, and is shown by the next", () => {
  const toolResult = messageSaying("in the call's tool result");
  const transcript = transcriptOf([userInput(0), response(1), genericStep(2, asAgyCarries(toolResult)), response(3, 'DONE')]);
  const byTheCall = shownToTheModel({ initialNumSteps: 1 }, transcript, 0);
  const byTheNext = shownToTheModel({ initialNumSteps: 3 }, transcript, byTheCall.readThrough);
  assert.deepEqual([idsShown(byTheCall), idsShown(byTheNext)], [[], [toolResult.id.toString()]]);
});

test("steps agy injected for the call on either side of its count are shown by it, up to its response", () => {
  const [before, at] = [messageSaying('injected before the count'), messageSaying("injected at the call's first index")];
  const transcript = transcriptOf([userInput(0), response(1, 'ok'), systemMessage(2, asAgyCarries(before)), systemMessage(3, asAgyCarries(at)), response(4, 'seen')]);
  assert.deepEqual(idsShown(shownToTheModel({ initialNumSteps: 3 }, transcript, 1)), [before.id.toString(), at.id.toString()]);
});

test("a call whose response is not yet written shows the steps before its count, and the board is told it read only up to there", () => {
  const [shown, later] = [messageSaying('before the count'), messageSaying('after the count')];
  const transcript = transcriptOf([userInput(0, asAgyCarries(shown)), systemMessage(1, asAgyCarries(later))]);
  const answer = shownToTheModel({ initialNumSteps: 1 }, transcript, 0);
  assert.deepEqual([idsShown(answer), answer.readThrough], [[shown.id.toString()], 1]);
});

/**
 * Two orders of one real agy run (agy 1.6.3): a tool is held and a message handed into it, Escape
 * cancels the tool and agy shows the wake after it, a prompt's model call is held and aborted by
 * Escape, and the user types the next prompt. Neither aborted call ran its PostInvocation, so the
 * board was last told it read up to the response before the held tool's.
 */
const afterTwoAborts = (wake, { answerTaken }) => transcriptOf([
  userInput(0), response(1, 'OK'), systemMessage(2, 'start the receiver'), response(3), status(genericStep(4, 'running in the background'), 'RUNNING'), response(5, 'DONE'),
  userInput(6, 'HOLD-UNTIL'), response(7), status(genericStep(8, 'Tool execution was canceled'), 'CANCELED'), systemMessage(9, asAgyCarries(wake)),
  userInput(10, 'think about it'),
  ...(answerTaken
    ? [response(11), status(genericStep(12, 'canceled'), 'CANCELED'), userInput(13, 'go on'), response(14, 'OK')]
    : [userInput(11, 'go on'), response(12)]),
]);

test("a message shown in a call that Escape aborted, where agy took the model's answer before the key, is shown by the next prompt's call", () => {
  const wake = messageSaying('handed into the canceled tool');
  assert.deepEqual(idsShown(shownToTheModel({ initialNumSteps: 14 }, afterTwoAborts(wake, { answerTaken: true }), 5)), [wake.id.toString()]);
});

test("a message shown in a call that Escape aborted before agy took the model's answer is shown by the next prompt's call", () => {
  const wake = messageSaying('handed into the canceled tool');
  assert.deepEqual(idsShown(shownToTheModel({ initialNumSteps: 12 }, afterTwoAborts(wake, { answerTaken: false }), 5)), [wake.id.toString()]);
});

test('where the board was never told of a read, or its record lies past the transcript, as one kept for another transcript, every step up to the response is shown', () => {
  const [first, second] = [messageSaying('typed first'), messageSaying('then injected')];
  const transcript = transcriptOf([userInput(0, asAgyCarries(first)), systemMessage(1, asAgyCarries(second)), response(2, 'ok')]);
  const expected = [first.id.toString(), second.id.toString()];
  assert.deepEqual([idsShown(shownToTheModel({ initialNumSteps: 2 }, transcript, 0)), idsShown(shownToTheModel({ initialNumSteps: 2 }, transcript, 40))], [expected, expected]);
});

test('the text keeps the \\r\\n line ends agy shows the model, so a frame in it is still found', () => {
  const message = messageSaying('two\nlines');
  const { text } = shownToTheModel({ initialNumSteps: 2 }, transcriptOf([userInput(0), systemMessage(1, asAgyCarries(message)), response(2)]), 0);
  assert.ok(text.includes('\r\n'), JSON.stringify(text));
  assert.deepEqual(idsIn(text), [message.id.toString()]);
});

test('an empty transcript gives no text, and a final line end is not a step', () => {
  assert.deepEqual(shownToTheModel({ initialNumSteps: 0 }, '', 0), { text: '', readThrough: 0 });
  assert.equal(shownToTheModel({ initialNumSteps: 1 }, transcriptOf([userInput(0, 'only')]), 0).text, 'only');
});

test('a transcript line that is not a step is refused as a bad invocation', () => {
  const valid = JSON.stringify(userInput(0));
  const notSteps = ['', 'not json', '[]', '{"type":"USER_INPUT"}', '{"step_index":"1","type":"USER_INPUT"}', '{"step_index":1}', '{"step_index":1,"type":"USER_INPUT","content":3}'];
  for (const line of notSteps) {
    assert.throws(() => shownToTheModel({ initialNumSteps: 1 }, `${valid}\n${line}\n${valid}\n`, 0), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation', JSON.stringify(line));
  }
});

test('an event whose initialNumSteps is not a count of steps, or a record of what was read that is not one, is refused as a bad invocation', () => {
  for (const initialNumSteps of [undefined, '3', -1, 1.5, null]) {
    assert.throws(() => shownToTheModel({ initialNumSteps }, '', 0), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation', String(initialNumSteps));
  }
  for (const from of [undefined, '3', -1, 1.5]) {
    assert.throws(() => shownToTheModel({ initialNumSteps: 1 }, '', from), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation', String(from));
  }
});

test('a conversation is prompted by each prompt a person typed, and by nothing agy injected that holds no message of the board', () => {
  const lines = [
    { step_index: 0, type: 'USER_INPUT', content: 'first' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok' },
    { step_index: 2, type: 'SYSTEM_MESSAGE', content: "a command's end" },
    { step_index: 3, type: 'USER_INPUT', content: 'second' },
  ].map((step) => JSON.stringify(step)).join('\n');
  assert.deepEqual([timesPrompted(''), timesPrompted(`${lines}\n`)], [0, 2]);
});

test('a conversation is prompted by each message of the board its model has answered after, once however often it stands there, and not yet by one no response follows', () => {
  const [first, second] = [messageSaying('answered'), messageSaying('on its way')];
  const answered = [userInput(0), response(1), systemMessage(2, asAgyCarries(first)), genericStep(3, asAgyCarries(first)), response(4)];
  const onItsWay = [...answered, systemMessage(5, 'start the receiver'), systemMessage(6, asAgyCarries(second))];
  assert.deepEqual([answered, onItsWay, [...onItsWay, response(7)]].map((steps) => timesPrompted(transcriptOf(steps))), [2, 2, 3]);
});
