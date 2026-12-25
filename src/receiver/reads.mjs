import { BoardRefusal } from '../refusal.mjs';
import { jsonObjectOrUndefined } from './json-object.mjs';
import { framedIds } from './frame.mjs';
import { shownToTheModel } from './transcript.mjs';

/*
 * What a session's model was shown, which a door writes read for the messages framed in, as the
 * row's `read` names where it comes from; which events arm a receiver, as the row's `arms` names;
 * and, for a row that reads the request its model answered, which request an answer answers.
 */

/**
 * How each way a row names reads what the model was shown from its event's input, with the effects
 * it may need: the text, and what to do once every read of it is answered, which only a transcript's
 * source needs.
 */
const READ_SOURCES = {
  json: async ({ field }, input) => {
    if (input === '') return textAlone('');
    const event = jsonObjectOrUndefined(input);
    const text = event?.[field] ?? '';
    if (event === undefined || typeof text !== 'string') throw new BoardRefusal('bad-invocation', `the event's input is a JSON object holding any prompt's text in ${JSON.stringify(field)}`);
    return textAlone(text);
  },
  messages: async ({ field }, input) => {
    const messages = jsonObjectOrUndefined(input)?.[field];
    if (!Array.isArray(messages)) throw new BoardRefusal('bad-invocation', `the event's input is a JSON object holding the conversation a model request carried, a list of messages, in ${JSON.stringify(field)}`);
    return textAlone(messages.map(shownText).filter((text) => text !== '').join('\n'));
  },
  transcript: async (source, input, { readFile, writeFile }) => {
    const { transcriptPath, initialNumSteps, artifactDirectoryPath } = jsonObjectOrUndefined(input) ?? {};
    if (typeof transcriptPath !== 'string' || typeof artifactDirectoryPath !== 'string' || artifactDirectoryPath === '') {
      throw new BoardRefusal('bad-invocation', "the event's input is a JSON object with the transcriptPath of the conversation's transcript, the initialNumSteps of the model call and the artifactDirectoryPath of the conversation's folder");
    }
    const record = readThroughRecordOf(artifactDirectoryPath);
    const { text, readThrough } = shownToTheModel({ initialNumSteps }, await transcriptText(readFile, transcriptPath), await readThroughFrom(readFile, record));
    return { text, kept: () => writeFile(record, JSON.stringify({ readThrough })) };
  },
};

const textAlone = (text) => ({ text, kept: async () => {} });

/**
 * Where a conversation keeps how far its transcript's reads were told the board, in the folder agy
 * gives its hooks for their state. It lives beside the transcript it counts steps of, so a fork,
 * a new conversation with a folder of its own, starts with none.
 */
const readThroughRecordOf = (folder) => `${folder}/scratch/agent-board-read-through.json`;

/**
 * The step a conversation's reads were last told the board up to; 0 where the record is missing,
 * damaged or cannot be read, which reads the transcript from its start and costs only reads made
 * again.
 */
async function readThroughFrom(readFile, record) {
  try {
    const { readThrough } = JSON.parse(await readFile(record));
    return Number.isSafeInteger(readThrough) && readThrough >= 0 ? readThrough : 0;
  } catch {
    return 0;
  }
}

/**
 * What the session's model was shown, as the row's `read` names where it comes from, and what to do
 * once the door has kept every read of its messages (`kept-reads.mjs`): a row that reads a transcript
 * then records how far it told the board of reads, so its next event shows only what came after;
 * the other rows do nothing. A read step that ends before it has kept the reads leaves the record
 * where it was, so the next event shows them again: the kept reads cannot hold what they were never
 * given.
 *
 * @param {object} harness
 * @param {string} input what the event gave on standard input
 * @param {{ readFile?: (path: string) => Promise<string>, writeFile?: (path: string, text: string) => Promise<void> }} [effects]
 *   the door's file read and write, which a row that reads a transcript uses and no other row does
 * @returns {Promise<{ text: string, kept: () => Promise<void> }>} the text, empty for an event
 *   that carries none
 * @throws {BoardRefusal} `bad-invocation` for input that is not what the row's event gives, a
 *   transcript that cannot be read or holds a line that is not a step, and a transcript's event that
 *   names no conversation folder
 */
export async function readOf(harness, input, effects = {}) {
  return READ_SOURCES[harness.read.by](harness.read, input, effects);
}

/**
 * How far a session whose row reads the request its model answered (`read.request`) has read: the
 * request kept until an answer to it reads it, as its event gave it, and the ids of the messages the
 * board has answered a read for in this process.
 *
 * @typedef {Readonly<{ asked: string | undefined, answered: ReadonlySet<string> }>} Reading
 */

/** @type {Reading} the reading of a session that has read nothing yet */
export const NOTHING_READ_YET = Object.freeze({ asked: undefined, answered: Object.freeze(new Set()) });

/**
 * The next step of a session's reading (`Reading`): a request's event is kept, replacing any kept
 * before; an event that shows the model answered (`read.answered`) reads the request kept and keeps
 * none, and one with none kept reads nothing; an answer that ended otherwise, as aborted, keeps the
 * request for the next answer, which carries the same conversation. Any other event, and any event of
 * a row that reads on its prompt event, changes nothing.
 *
 * What an answer reads is its request as far as the board has not answered it: the messages of its
 * conversation that frame a message the board has answered no read for. A request carries the whole
 * conversation, so a message framed once is in every later request; reading only what is new keeps
 * each read to the messages a step brought, and an answer whose request brings none reads nothing.
 *
 * @param {object} harness
 * @param {Reading} reading
 * @param {{ name: string, input: string }} event the event's name and its input as text
 * @returns {{ reading: Reading, read?: string }} the reading after the event, and the request to read,
 *   as `readOf` reads it, where the event answered one whose conversation frames a message the board
 *   has not answered
 */
export function afterRequestEvent(harness, reading, { name, input }) {
  const { request, answered } = harness.read;
  if (request === undefined) return { reading };
  if (name === request) return { reading: { ...reading, asked: input } };
  if (name !== answered.event || reading.asked === undefined || !isAnswer(answered, input)) return { reading };
  const read = unansweredPart(harness.read, reading.asked, reading.answered);
  return { reading: { ...reading, asked: undefined }, ...(read === undefined ? {} : { read }) };
}

/**
 * The reading once the read door has answered: each message it recorded read, holds to record
 * later, refused or kept to ask for again (`kept-reads.mjs`) is answered, and no later answer asks
 * for it again, as the kept reads hold what the board did not answer. A read door that gave no
 * answer, as one that failed before it kept the reads or was ended, moves nothing, so the next
 * answer, whose request still carries the message, asks for it again: the kept reads cannot hold
 * what they were never given.
 *
 * @param {Reading} reading
 * @param {{ read: string[], queued: string[], refused: { id: string }[], kept: string[] }} answer what the read door printed
 * @returns {Reading}
 */
export function afterReadAnswered(reading, { read, queued, refused, kept }) {
  return { ...reading, answered: new Set([...reading.answered, ...read, ...queued, ...refused.map(({ id }) => id), ...kept]) };
}

/**
 * The request `asked`, holding only the messages of its conversation that frame a message not in
 * `answered`; undefined where none does. A request that holds no conversation is given as it is, for
 * the read door to refuse.
 */
function unansweredPart({ field }, asked, answered) {
  const request = jsonObjectOrUndefined(asked);
  if (!Array.isArray(request?.[field])) return asked;
  const unanswered = request[field].filter((message) => framedIds(shownText(message)).some((id) => !answered.has(id.toString())));
  return unanswered.length === 0 ? undefined : JSON.stringify({ ...request, [field]: unanswered });
}

/** Whether `input` is an event whose message is `answered.role`'s, ending with one of `answered.stopReasons`. */
function isAnswer(answered, input) {
  const message = jsonObjectOrUndefined(input)?.[answered.field];
  return message?.role === answered.role && answered.stopReasons.includes(message.stopReason);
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
 * @returns {boolean} whether the event arms a receiver, as the row's `arms` names
 */
export function armsReceiver(harness, input) {
  return ARMING_EVENTS[harness.arms.by](harness.arms, jsonObjectOrUndefined(input));
}

/** Which events arm a receiver, for each way a row names them. */
const ARMING_EVENTS = {
  every: () => true,
  message: ({ field, role }, event) => event?.[field]?.role === role,
};

/**
 * The text a message of a conversation shows the model: its content where that is a string, the text
 * of each of its text parts, one to a line, and a summary's; none for a message of a shape the board does not know, as pi lets an
 * extension add roles of its own.
 */
export function shownText(message) {
  if (typeof message?.summary === 'string') return message.summary;
  const { content } = message ?? {};
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n');
}
