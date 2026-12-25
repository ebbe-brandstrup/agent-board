import { HARNESS_ROWS } from '../receiver/harness-rows.mjs';
import { armsReceiver } from '../receiver/reads.mjs';

/**
 * What pi's extension does for each event pi gives it, and what an ended command of the board means
 * to the session and its user, decided from pi's row. The extension only runs what these say, in
 * the order they say it, and lets go of its receivers at the session's end.
 */

const PI = HARNESS_ROWS.pi;

/** The events `board-state` is given: those pi's row maps to the session's turn, and its end. */
const STATE_EVENTS = new Set([...Object.keys(PI.events), PI.ends.name]);
/** The events that end the session's turn, each of which runs a receiver named for it once it is recorded. */
export const TURN_ENDS = new Set(Object.keys(PI.events).filter((name) => PI.events[name] === 'turn-ended'));
/** The events that carry a model request, or may show its answer, which decide what is read. */
const REQUEST_EVENTS = new Set([PI.read.request, PI.read.answered.event]);
/** The event that starts a session's run, whose reason the receiver is given. */
const SESSION_START = 'session_start';
/** The event pi runs as a message enters the conversation, which arms a receiver where the row says the message does. */
const MESSAGE_START = 'message_start';
/** The event pi runs as a prompt arrives, from its user or from an extension, which tells who started a turn (`afterPiEvent`). */
const INPUT = 'input';
/** The event pi runs before a prompt begins a turn, whose handler may add a message for the model. */
const TURN_BEGINS = 'before_agent_start';

/** Every event the extension handles. */
export const PI_EVENTS = Object.freeze([...new Set([SESSION_START, INPUT, TURN_BEGINS, MESSAGE_START, ...STATE_EVENTS, ...REQUEST_EVENTS])]);

/**
 * @typedef {{ step: 'stop-receivers' } | { step: 'start-receiver', args: string[] } | { step: 'read' } | { step: 'record-state', args?: string[] } | { step: 'tell-prompt' } | { step: 'file-turn' }} Step
 *   `stop-receivers`: ask every receiver the extension runs to stop (`stepTaken` starts none after);
 *   `start-receiver`: run the session's receiver with `args` after its session;
 *   `read`: give the event to the session's reading (`afterRequestEvent`), and run `board-read` for what it reads;
 *   `record-state`: give the event to `board-state`, named as the event, with `args` where given;
 *   `tell-prompt`: give the prompt to `board-turn`, and the model what it answers;
 *   `file-turn`: give the session's turns to `board-turn`, which posts the one that ended
 */

/**
 * The steps the extension takes for pi's event `name`, in the order it takes them, awaiting each
 * but a receiver's start. A receiver started for the event comes before the event is recorded,
 * and one started for the turn's end after it, so it arms only once the end is recorded. The
 * session's end stops the receivers before the end is recorded, so a board slow to record it holds
 * none of them.
 *
 * @param {string} name the event's name, as pi gives it to `pi.on`
 * @param {object} event the event
 * @param {{ handAgain?: string[] }} [taken] the wakes pi took back that the turn's end hands again (`afterPiEvent`), which `board-state` releases as it records the end
 * @returns {Step[]} none for an event the extension does not handle
 */
export function stepsOn(name, event, { handAgain = [] } = {}) {
  return [
    ...stepsBefore(name, event),
    ...(REQUEST_EVENTS.has(name) ? [{ step: 'read' }] : []),
    ...(STATE_EVENTS.has(name) ? [recordState(handAgain)] : []),
    ...(TURN_ENDS.has(name) ? [{ step: 'start-receiver', args: ['--event', name] }, { step: 'file-turn' }] : []),
  ];
}

function recordState(handAgain) {
  return handAgain.length === 0 ? { step: 'record-state' } : { step: 'record-state', args: ['--hand-again', handAgain.join(',')] };
}

function stepsBefore(name, event) {
  if (name === SESSION_START) return [{ step: 'start-receiver', args: ['--session-start', event?.reason] }];
  if (name === MESSAGE_START && armsReceiver(PI, JSON.stringify(event))) return [{ step: 'start-receiver', args: [] }];
  if (name === PI.ends.name) return [{ step: 'stop-receivers' }];
  if (name === TURN_BEGINS || (name === INPUT && joinsATurn(event))) return [{ step: 'tell-prompt' }];
  return [];
}

/** Whether an input was typed into a turn that goes on, for which pi runs no `before_agent_start`. */
function joinsATurn(event) {
  return event?.source === 'interactive' && event.streamingBehavior !== undefined;
}

/**
 * Whether the extension takes `step` now: once the session has ended, it starts no receiver, whichever
 * event asked for one, as an event's steps may still be running when the end stops the receivers.
 *
 * @param {Step} step
 * @param {{ sessionEnded: boolean }} when whether the session's end has stopped its receivers
 * @returns {boolean}
 */
export function stepTaken(step, { sessionEnded }) {
  return !(sessionEnded && step.step === 'start-receiver');
}

/**
 * @typedef {{ status: number | null, signal?: string | null, stdout: string, stderr: string }} Ended
 *   how a command of the board ended: its exit status, the signal that ended it, and what it printed
 */

/**
 * What a receiver's end means: the wake it handed over, sent to the session as a follow-up message, with
 * the ids of the messages it carries;
 * why it did not answer, told to the user as an error; or nothing. A receiver that ends after the
 * session's end means nothing, as it was asked to stop.
 *
 * @param {Ended} ended
 * @param {{ sessionEnded: boolean }} when whether the session had ended when the receiver did
 * @returns {{ send: string, ids: string[] } | { tell: string } | {}}
 */
export function receiverEndMeans(ended, { sessionEnded }) {
  if (sessionEnded) return {};
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const { text: wake, handedOver } = jsonOf(ended.stdout) ?? {};
  return typeof wake === 'string' && wake !== '' ? { send: wake, ids: Array.isArray(handedOver) ? handedOver.map(String) : [] } : {};
}

/**
 * What `board-read`'s end means: its answer, `{ read, queued, refused, kept }`, which moves the
 * session's reading, with the sentence the door gave on standard error, why a read of the user's
 * was not written, told to the user; nothing, where the session is on no board; or why there is no answer, its
 * refusal included, told to the user as an error.
 *
 * @param {Ended} ended
 * @returns {{ answer: { read: string[], queued: string[], refused: object[], kept: string[] }, tell?: string } | { tell: string } | {}}
 */
export function readEndMeans(ended) {
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const answer = jsonOf(ended.stdout) ?? {};
  if (answer.onBoard === false) return {};
  const { read, queued, refused, kept } = answer;
  if (![read, queued, refused, kept].every(Array.isArray)) return { tell: 'agent-board: board-read answered with no read' };
  const told = ended.stderr.trim();
  return { answer: { read, queued, refused, kept }, ...(told === '' ? {} : { tell: `agent-board: ${told}` }) };
}

/**
 * What `board-state`'s end means: the wakes it released, where it names some it was asked to; the
 * sentence it gave on standard error where it succeeded with one, such as why an event it gave up on
 * was not recorded; otherwise why, told to the user as an error.
 *
 * @param {Ended} ended
 * @returns {{ released?: string[], tell?: string }}
 */
export function stateEndMeans(ended) {
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const { released } = jsonOf(ended.stdout) ?? {};
  const told = ended.stderr.trim();
  return { ...(Array.isArray(released) ? { released: released.map(String) } : {}), ...(told === '' ? {} : { tell: `agent-board: ${told}` }) };
}

/**
 * What `board-turn`'s end means: what the model is told beside its prompt, where it is told something, and what
 * the user is, a message the board refused or why the command did not answer.
 *
 * @param {Ended} ended
 * @returns {{ context?: string, tell?: string }}
 */
export function turnEndMeans(ended) {
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const { context } = jsonOf(ended.stdout) ?? {};
  const told = ended.stderr.trim();
  return { ...(typeof context === 'string' ? { context } : {}), ...(told === '' ? {} : { tell: `agent-board: ${told}` }) };
}

/** Why a command did not answer, as the user is told: what it printed on standard error, or the signal that ended it. */
function whyNotAnswered({ stderr, signal }) {
  return `agent-board: ${stderr.trim() || `the command was ended by ${signal ?? 'an unknown cause'}`}`;
}

function jsonOf(text) {
  try {
    const value = JSON.parse(text);
    return value?.constructor === Object ? value : undefined;
  } catch {
    return undefined;
  }
}
