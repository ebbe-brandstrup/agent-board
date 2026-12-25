/**
 * The board's door for pi: an extension pi loads, which runs the board's commands for the session's
 * events. It does nothing of its own unless `BOARD_MEMBER` names the member, as each command it
 * runs answers that the session is not on the board. Which steps it takes for each event, in what
 * order, and what an ended command means, are decided by pi's row (`stepsOn` and the `...EndMeans`
 * functions of `src/pi/steps.mjs`); the extension runs those steps and lets go of its receivers.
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
 *   quits, for the step's bound at most (`STEP_WAIT_MS`): a read the board's forwarder has not decided by then is
 *   left with the board, queued, and one that did not reach the board is kept on this machine and
 *   asked for again at the member's next read step here; a read whose door gave no answer is
 *   asked for again at the next answer. A message enters the conversation before any request carries it, even in a turn an exit
 *   cuts short, so its entering is not taken for a read.
 * - Each event pi's row maps to the session's turn, and its end event, is given to `board-state`,
 *   which the extension awaits, as pi awaits the extension, so the turn's events reach the record in
 *   the order pi runs them, before pi goes on, for the step's bound at most.
 * - It follows the session's turns (`piTurns`), as pi alone says who wrote a prompt. It gives `board-turn` each prompt,
 *   and adds what that answers to what the model is shown, unseen by the user; and it gives it the turns once one has
 *   ended, which posts it apart from pi, so neither holds pi.
 * - Once the turn's end is recorded, it runs a receiver named for that event, which arms where the
 *   session has no receiver of its own, as after a wake pi took back into its editor.
 * - At `session_shutdown` it first asks its receivers to stop and lets go of them, and then records
 *   the end; no receiver's wake is sent after that. pi ends none of an extension's processes, and in
 *   print mode exits only once none holds its process, so a receiver slow to stop does not keep it.
 *
 * A command that refuses is told to the user as an error, with its reason, and one ended by a signal
 * the extension did not send, with the signal.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HARNESS_ROWS } from '../../src/receiver/harness-rows.mjs';
import { afterReadAnswered, afterRequestEvent, NOTHING_READ_YET } from '../../src/receiver/reads.mjs';
import { PI_EVENTS, readEndMeans, receiverEndMeans, stateEndMeans, stepTaken, stepsOn, turnEndMeans } from '../../src/pi/steps.mjs';
import { afterPiEvent, afterReleased, afterWakeSent, KEPT_ENTRY, NOTHING_SENT } from '../../src/pi/taken-back.mjs';
import { piTurns } from '../../src/turns/pi.mjs';

const PI = HARNESS_ROWS.pi;

export default function boardExtension(pi) {
  const receivers = new Set();
  let sessionEnded = false;
  /** Which wakes pi took back, as `afterWakeSent` and `afterPiEvent` move it. */
  let taken = NOTHING_SENT;

  /** Tells the user what an ended command means for them, where it means anything. */
  const told = (ctx, { tell }) => {
    if (tell !== undefined) ctx.ui.notify(tell, 'error');
  };

  /** Runs the session's receiver with `args`, and sends the wake it ends with to the session. */
  const startReceiver = (ctx, args) => {
    const receiver = run('board-receive', ['--session', sessionOf(ctx), ...args], '');
    receivers.add(receiver.child);
    receiver.ended.then((ended) => {
      receivers.delete(receiver.child);
      const means = receiverEndMeans(ended, { sessionEnded });
      if (means.send !== undefined) {
        taken = afterWakeSent(taken, means.ids);
        pi.sendUserMessage(means.send, { deliverAs: 'followUp' });
      }
      told(ctx, means);
    });
  };

  /** How far the session has read, as `afterRequestEvent` and `afterReadAnswered` move it. */
  let reading = NOTHING_READ_YET;
  const readWhenAnswered = async (name, event, ctx) => {
    const step = afterRequestEvent(PI, reading, { name, input: JSON.stringify(event) });
    reading = step.reading;
    if (step.read === undefined) return;
    const means = readEndMeans(await run('board-read', [], step.read).ended);
    if (means.answer !== undefined) reading = afterReadAnswered(reading, means.answer);
    told(ctx, means);
  };

  /** Keeps the ids taken back with the session where they changed (`KEPT_ENTRY`). */
  const kept = ({ state, keep }) => {
    taken = state;
    if (keep !== undefined) pi.appendEntry(KEPT_ENTRY, { takenBack: keep });
  };

  const recordState = async (name, event, ctx, args = []) => {
    const means = stateEndMeans(await run('board-state', ['--session', sessionOf(ctx), '--event', name, ...args], JSON.stringify(event)).ended);
    if (means.released !== undefined) kept(afterReleased(taken, means.released));
    told(ctx, means);
  };

  const turns = piTurns(randomUUID);
  const runTurnDoor = async (name, fields, ctx) => {
    const means = turnEndMeans(await run('board-turn', ['--event', name], JSON.stringify({ turns: turns.turns(), turn: turns.current(), ...fields })).ended);
    told(ctx, means);
    return means.context;
  };

  /** Gives the model what `board-turn` says of a prompt: beside the prompt that begins a turn, or as a message of its own before one that joins it. */
  const tellPrompt = async (name, event, ctx) => {
    const begins = event.streamingBehavior === undefined;
    const content = await runTurnDoor(name, { prompt: begins ? event.prompt : event.text, begins }, ctx);
    if (content === undefined) return undefined;
    const message = { customType: 'agent-board', content, display: false };
    if (begins) return { message };
    pi.sendMessage(message, { deliverAs: event.streamingBehavior });
    return undefined;
  };

  const stopReceivers = () => {
    sessionEnded = true;
    for (const child of receivers) stopAndLetGo(child);
  };

  const take = {
    'stop-receivers': stopReceivers,
    'start-receiver': (_name, _event, ctx, { args }) => startReceiver(ctx, args),
    read: (name, event, ctx) => readWhenAnswered(name, event, ctx),
    'record-state': (name, event, ctx, { args }) => recordState(name, event, ctx, args),
    'tell-prompt': tellPrompt,
    'file-turn': async (name, _event, ctx) => { await runTurnDoor(name, {}, ctx); },
  };
  for (const name of PI_EVENTS) {
    pi.on(name, async (event, ctx) => {
      const after = afterPiEvent(taken, { name, event, pending: ctx.hasPendingMessages(), entries: () => ctx.sessionManager.getBranch() });
      kept(after);
      turns.take(name, event, ctx);
      let answer;
      for (const step of stepsOn(name, event, after)) {
        if (stepTaken(step, { sessionEnded })) answer = await take[step.step](name, event, ctx, step) ?? answer;
      }
      return answer;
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

/** Asks a receiver to stop, and lets go of it: neither its pipes nor its process keep pi's own process alive. */
function stopAndLetGo(child) {
  child.kill('SIGTERM');
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
  child.unref();
}
