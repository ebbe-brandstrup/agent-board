import { BoardRefusal } from '../refusal.mjs';
import { jsonObjectOrUndefined } from './json-object.mjs';
import { transcriptWindow } from './transcript.mjs';

/*
 * The prompt-side text a harness row's event gives a receiver, which it writes read for the messages
 * framed in, and which events are prompts at all, each read the way the row's `prompt` names.
 */

/** How each way a row names reads the prompt-side text from its event's input, with the effects it may need. */
const PROMPT_SOURCES = {
  message: async (prompt, input) => messageText(promptMessage(prompt, eventOf(prompt, input))),
  json: async ({ field }, input) => {
    if (input === '') return '';
    const event = jsonObjectOrUndefined(input);
    const text = event?.[field] ?? '';
    if (event === undefined || typeof text !== 'string') throw new BoardRefusal('bad-invocation', `the event's input is a JSON object holding any prompt's text in ${JSON.stringify(field)}`);
    return text;
  },
  transcript: async (prompt, input, { readFile }) => {
    const { transcriptPath, initialNumSteps } = jsonObjectOrUndefined(input) ?? {};
    if (typeof transcriptPath !== 'string') throw new BoardRefusal('bad-invocation', "the event's input is a JSON object with the transcriptPath of the conversation's transcript and the initialNumSteps of the model call");
    return transcriptWindow({ initialNumSteps }, await transcriptText(readFile, transcriptPath));
  },
};

/**
 * @param {object} harness
 * @param {string} input what the event gave on standard input
 * @param {{ readFile?: (path: string) => Promise<string> }} [effects] the door's file read, which a
 *   row that reads its text from a transcript the event names uses and no other row does
 * @returns {Promise<string>} the prompt's text, empty for an event that carries none
 * @throws {BoardRefusal} `bad-invocation` for input that is not what the row's event gives, and for
 *   a transcript that cannot be read or holds a line that is not a step
 */
export async function promptOf(harness, input, effects = {}) {
  return PROMPT_SOURCES[harness.prompt.by](harness.prompt, input, effects);
}

async function transcriptText(readFile, path) {
  try {
    return await readFile(path);
  } catch (error) {
    throw new BoardRefusal('bad-invocation', `the transcript the event names, ${JSON.stringify(path)}, cannot be read: ${error.message}`);
  }
}

/**
 * @param {object} harness
 * @param {string} input the event a door runs the receiver on, as it gives it on standard input
 * @returns {boolean} whether the event is the session's prompt-side event, which arms a receiver
 */
export function isPromptEvent(harness, input) {
  return PROMPT_EVENTS[harness.prompt.by]?.(harness.prompt, input) ?? true;
}

/** Which events arm a receiver, for each way a row names that tells them apart; every event, for the others. */
const PROMPT_EVENTS = {
  message: (prompt, input) => promptMessage(prompt, jsonObjectOrUndefined(input)) !== undefined,
};

/** The message `event` holds in `field` where it is `role`'s, and so a prompt; none otherwise. */
function promptMessage({ field, role }, event) {
  const message = event?.[field];
  return message?.role === role ? message : undefined;
}

/** The event `input` gives, as a JSON object; none for no input, as a session starting gives. */
function eventOf({ field }, input) {
  if (input === '') return undefined;
  const event = jsonObjectOrUndefined(input);
  if (event === undefined) throw new BoardRefusal('bad-invocation', `the event's input is a JSON object holding its message in ${JSON.stringify(field)}`);
  return event;
}

/**
 * A message's text: its content where that is a string, and otherwise the text of each of its text
 * parts, one to a line; empty for no message.
 */
function messageText(message) {
  if (message === undefined) return '';
  const { content } = message;
  if (typeof content === 'string') return content;
  const texts = Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => part.text) : [undefined];
  if (texts.some((text) => typeof text !== 'string')) throw new BoardRefusal('bad-invocation', "the message's content is a string or a list of parts, each text part holding its text");
  return texts.join('\n');
}
