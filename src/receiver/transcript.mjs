import { BoardRefusal } from '../refusal.mjs';
import { jsonObjectOrUndefined } from './json-object.mjs';

const MODEL_RESPONSE = 'PLANNER_RESPONSE';
const TYPED_PROMPT = 'USER_INPUT';

/**
 * The text a model call newly showed the model, read from the conversation's transcript, which holds
 * one JSON object per line, one per step, each with its `step_index`, its `type` and, for most types,
 * the `content` the model saw. A model response that only calls tools has none, or an empty one.
 *
 * Every step the model sees for the first time in a call lies after its previous response, so the
 * window is the steps after the last model response before step `initialNumSteps`, the steps of
 * the call just made included, or every step where no response precedes it. A step agy injected for
 * the call may lie on either side of the count, and lies in the window on both. A step may lie in
 * two calls' windows, which reads its frames twice and changes nothing.
 *
 * @param {{ initialNumSteps: number }} event the model call's event, whose count is the steps the
 *   conversation held when the call began
 * @param {string} transcript the transcript file's text
 * @returns {string} the windowed steps' contents, line ends as agy shows them, joined by `\n`; empty
 *   for an empty transcript
 * @throws {BoardRefusal} `bad-invocation` for a count that is not a whole number of steps, and for a
 *   line of the transcript that is not a step
 */
export function transcriptWindow({ initialNumSteps }, transcript) {
  requireStepCount(initialNumSteps);
  const steps = stepsOf(transcript);
  const previousResponse = steps.findLastIndex(({ index, type }) => type === MODEL_RESPONSE && index < initialNumSteps);
  return steps.slice(previousResponse + 1).map(({ content }) => content).join('\n');
}

/**
 * @param {string} transcript the transcript file's text
 * @returns {number} how many prompts a person typed into the conversation, the steps of type
 *   `USER_INPUT`; nothing agy injects, a background command's output or a hook's message, counts
 * @throws {BoardRefusal} `bad-invocation` for a line of the transcript that is not a step
 */
export function typedPrompts(transcript) {
  return stepsOf(transcript).filter(({ type }) => type === TYPED_PROMPT).length;
}

function requireStepCount(count) {
  if (!Number.isSafeInteger(count) || count < 0) throw new BoardRefusal('bad-invocation', `the event's initialNumSteps is a whole number of steps, and this one is ${JSON.stringify(count)}`);
}

/** @returns {{ index: number, type: string, content: string }[]} the transcript's steps in its order */
function stepsOf(transcript) {
  if (transcript === '') return [];
  const lines = transcript.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map(stepOf);
}

function stepOf(line) {
  const { step_index: index, type, content = '' } = jsonObjectOrUndefined(line) ?? {};
  if (!Number.isSafeInteger(index) || index < 0 || typeof type !== 'string' || typeof content !== 'string') {
    throw new BoardRefusal('bad-invocation', `a line of the transcript is a JSON object with a step_index, a type and, where it has one, a content text: ${JSON.stringify(line.slice(0, 80))}`);
  }
  return { index, type, content };
}
