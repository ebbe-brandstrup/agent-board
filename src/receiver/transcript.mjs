import { BoardRefusal } from '../refusal.mjs';
import { framedIds } from './frame.mjs';
import { jsonObjectOrUndefined } from './json-object.mjs';

const MODEL_RESPONSE = 'PLANNER_RESPONSE';
const TYPED_PROMPT = 'USER_INPUT';

/**
 * What a model call showed the model that the board has not been told it read, read from the
 * conversation's transcript, which holds one JSON object per line, one per step, each with its
 * `step_index`, its `type` and, for most types, the `content` the model saw.
 *
 * A call is shown every step before its own response, the first model response at or after
 * `initialNumSteps`, or, where that is not written yet, before `initialNumSteps`; a step agy
 * injected for the call lies on either side of the count, and a tool's result written after the
 * response is shown to the next call. The text is those steps from `from` on, where `from` is how
 * far the board was last told of reads, kept by the caller and moved to `readThrough` only once
 * the reads of this text are answered. So a frame stays in every later call's text until a read
 * of it is answered, whichever hook did not run: Escape, which runs none, a kill between a
 * response and its hook, and a hook that failed each leave the record where it was. A `from` past
 * the transcript's last step is one kept for another transcript, and reads from its start.
 *
 * @param {{ initialNumSteps: number }} event the model call's event, whose count is the steps the
 *   conversation held when the call began
 * @param {string} transcript the transcript file's text
 * @param {number} from the first step whose reads the board has not been told of; 0 where it never was
 * @returns {{ text: string, readThrough: number }} `text` the steps' contents, line ends as agy
 *   shows them, joined by `\n`, empty for an empty transcript; `readThrough` the step the board is
 *   told of reads up to once those of `text` are answered
 * @throws {BoardRefusal} `bad-invocation` for a count or a `from` that is not a whole number of
 *   steps, and for a line of the transcript that is not a step
 */
export function shownToTheModel({ initialNumSteps }, transcript, from) {
  requireStepCount(initialNumSteps, "the event's initialNumSteps");
  requireStepCount(from, 'the step reads were last told of');
  const steps = stepsOf(transcript);
  const readThrough = steps.find(({ index, type }) => type === MODEL_RESPONSE && index >= initialNumSteps)?.index ?? initialNumSteps;
  const start = from > lastIndex(steps) + 1 ? 0 : from;
  const text = steps.filter(({ index }) => index >= start && index < readThrough).map(({ content }) => content).join('\n');
  return { text, readThrough };
}

const lastIndex = (steps) => Math.max(-1, ...steps.map(({ index }) => index));

/**
 * How often the conversation was prompted: once for each prompt a person typed, a step of type `USER_INPUT`, and once
 * for each message of the board its model has answered after, however often that stands there. A message no response
 * follows is still on its way to the model and does not count, and nothing else agy injects does.
 *
 * @param {string} transcript the transcript file's text
 * @returns {number}
 * @throws {BoardRefusal} `bad-invocation` for a line of the transcript that is not a step
 */
export function timesPrompted(transcript) {
  const steps = stepsOf(transcript);
  const answered = steps.slice(0, steps.findLastIndex(({ type }) => type === MODEL_RESPONSE) + 1);
  const messages = framedIds(answered.map(({ content }) => content).join('\n'));
  return steps.filter(({ type }) => type === TYPED_PROMPT).length + messages.length;
}

function requireStepCount(count, what) {
  if (!Number.isSafeInteger(count) || count < 0) throw new BoardRefusal('bad-invocation', `${what} is a whole number of steps, and this one is ${JSON.stringify(count)}`);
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
