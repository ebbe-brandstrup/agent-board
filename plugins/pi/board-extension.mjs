/**
 * The board's door for pi: an extension pi loads, which runs the board's commands for the session's
 * events. It does nothing of its own unless `BOARD_MEMBER` names the member, as each command it
 * runs answers that the session is not on the board.
 *
 * - At `session_start` it runs the session's receiver, with the event's reason, and each
 *   `message_start` that pi's row says arms one (`armsReceiver`), as a user message entering the
 *   conversation the model is shown does, runs the next one, which retires the earlier receiver.
 *   A receiver that ends with text, its wake, is sent to the session as a follow-up message.
 * - It gives each model request and each message's end to the row's rule of which request an answer
 *   answers (`afterRequestEvent`), and where an answer reads a request that frames a message the
 *   board has not answered a read for, gives `board-read` that part of it, which writes read for the
 *   messages framed there; the board's answer moves the session's reading (`afterReadAnswered`), so
 *   no later answer asks again, and an answer that brings no new message starts nothing. It awaits
 *   the read, as pi awaits the extension, so a read is written before pi goes on, and before it
 *   quits, for `READ_TIMEOUT_MS` at most: a read the board's forwarder has not decided by then is
 *   left with the board, queued, and one that did not reach the board is asked for again at the next
 *   answer. A message enters the conversation before any request carries it, even in a turn an exit
 *   cuts short, so its entering is not taken for a read.
 * - Each event pi's row maps to the session's turn, and its end event, is given to `board-state`,
 *   which the extension awaits, as pi awaits the extension, so the turn's events reach the record in
 *   the order pi runs them, before pi goes on.
 * - Once the turn's end is recorded, it runs a receiver named for that event, which arms where the
 *   session has no receiver of its own, as after a wake pi took back into its editor.
 * - At `session_shutdown` it first asks its receivers to stop and lets pi exit without waiting for
 *   them, as pi ends none of an extension's processes and waits for any it still holds, and then
 *   records the end; no receiver's wake is sent after that.
 *
 * A command that refuses is told to the user as an error, with its reason, and one ended by a signal
 * the extension did not send, with the signal.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HARNESS_ROWS } from '../../src/receiver/harness-rows.mjs';
import { afterReadAnswered, afterRequestEvent, armsReceiver, NOTHING_READ_YET } from '../../src/receiver/reads.mjs';

const PI = HARNESS_ROWS.pi;
/** The events `board-state` is given: those pi's row maps to the session's turn, and its end. */
const STATE_EVENTS = new Set([...Object.keys(PI.events), PI.ends.name]);
/** The events that end the session's turn, each of which runs a receiver named for it once it is recorded. */
const TURN_ENDS = new Set(Object.keys(PI.events).filter((name) => PI.events[name] === 'turn-ended'));
/** The events that carry a model request, or may show its answer, which decide what is read. */
const REQUEST_EVENTS = new Set([PI.read.request, PI.read.answered.event]);
/**
 * The longest a read holds pi's step, in milliseconds: the bound agy's plugin gives the hook that
 * reads after its model answers, `PostInvocation`, the same read at the same moment of a turn.
 */
const READ_TIMEOUT_MS = 60_000;

export default function boardExtension(pi) {
  const receivers = new Set();
  let shutDown = false;

  /** Runs the session's receiver, fed `input`, and sends the wake it ends with to the session. */
  const startReceiver = (ctx, args, input) => {
    if (shutDown) return;
    const receiver = run('board-receive', ['--session', sessionOf(ctx), ...args], input);
    receivers.add(receiver.child);
    receiver.ended.then((ended) => {
      receivers.delete(receiver.child);
      if (shutDown) return;
      const { status, stdout } = ended;
      if (status !== 0) return tellRefusal(ctx, ended);
      const wake = wakeIn(stdout);
      if (wake !== undefined) pi.sendUserMessage(wake, { deliverAs: 'followUp' });
    });
  };

  const recordState = async (name, event, ctx) => {
    const ended = await run('board-state', ['--session', sessionOf(ctx), '--event', name], JSON.stringify(event)).ended;
    if (ended.status !== 0) tellRefusal(ctx, ended);
  };

  const stopReceivers = () => {
    shutDown = true;
    for (const child of receivers) stopAndLetGo(child);
  };

  /** How far the session has read, as `afterRequestEvent` and `afterReadAnswered` move it. */
  let reading = NOTHING_READ_YET;
  const readWhenAnswered = async (name, event, ctx) => {
    const step = afterRequestEvent(PI, reading, { name, input: JSON.stringify(event) });
    reading = step.reading;
    if (step.read === undefined) return;
    const ended = await run('board-read', ['--timeout', String(READ_TIMEOUT_MS)], step.read).ended;
    const answer = ended.status === 0 ? answerIn(ended.stdout) : undefined;
    if (answer === undefined) return tellRefusal(ctx, ended);
    reading = afterReadAnswered(reading, answer);
  };

  /** What the extension does for an event beside recording it, before it does. */
  const alsoOn = {
    session_start: (event, ctx) => startReceiver(ctx, ['--session-start', event.reason], ''),
    message_start: (event, ctx) => {
      if (armsReceiver(PI, JSON.stringify(event))) startReceiver(ctx, [], '');
    },
    session_shutdown: stopReceivers,
  };
  for (const name of new Set([...STATE_EVENTS, ...Object.keys(alsoOn), ...REQUEST_EVENTS])) {
    pi.on(name, async (event, ctx) => {
      alsoOn[name]?.(event, ctx);
      if (REQUEST_EVENTS.has(name)) await readWhenAnswered(name, event, ctx);
      if (STATE_EVENTS.has(name)) await recordState(name, event, ctx);
      if (TURN_ENDS.has(name)) startReceiver(ctx, ['--event', name], '');
    });
  }
}

/**
 * Runs one of the board's commands built beside this file, as pi's member, fed `input` on standard
 * input. @returns {{ child: import('node:child_process').ChildProcess, ended: Promise<{ status: number | null, stdout: string, stderr: string }> }}
 */
function run(command, args, input) {
  const child = spawn(process.execPath, [fileURLToPath(new URL(`${command}.mjs`, import.meta.url)), '--harness', 'pi', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { out.stdout += chunk; });
  child.stderr.on('data', (chunk) => { out.stderr += chunk; });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const ended = new Promise((resolve) => {
    child.once('error', (error) => resolve({ status: null, stdout: '', stderr: error.message }));
    child.once('close', (status, signal) => resolve({ status, signal, ...out }));
  });
  return { child, ended };
}

const sessionOf = (ctx) => ctx.sessionManager.getSessionId();

/** The wake a receiver's outcome carries as `text`, where it ended handing one over. */
function wakeIn(stdout) {
  try {
    const { text } = JSON.parse(stdout);
    return typeof text === 'string' && text !== '' ? text : undefined;
  } catch {
    return undefined;
  }
}

/** The board's answer to a read, `{ read, queued, refused }`, where the command printed one. */
function answerIn(stdout) {
  try {
    const { read, queued, refused } = JSON.parse(stdout);
    return [read, queued, refused].every(Array.isArray) ? { read, queued, refused } : undefined;
  } catch {
    return undefined;
  }
}

/** Tells the user why a command did not answer: its reason on standard error, or the signal that ended it. */
function tellRefusal(ctx, { stderr, signal }) {
  const why = stderr.trim() || `the command was ended by ${signal ?? 'an unknown cause'}`;
  ctx.ui.notify(`agent-board: ${why}`, 'error');
}

/** Asks a receiver to stop, and lets pi exit without waiting for it. */
function stopAndLetGo(child) {
  child.kill('SIGTERM');
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
  child.unref();
}
