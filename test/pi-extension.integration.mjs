import { describe, test, beforeEach, afterEach, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { doorPath } from './support/places/commands.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { startPiSession } from './support/places/pi/pi-session.mjs';
import { slowBoardAtShutdown } from './support/places/pi/slow-board.mjs';
import { installedHarness, startRealHarness } from './support/places/real-harness/real-harness.mjs';
import { allInTurn } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { envOver } from './support/values/command-env.mjs';
import { recordingOf } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of the pi extension, `dist/pi-extension/`: each case loads the built extension in a
 * stand-in pi that replays pi's recorded events to it, awaiting each handler as pi does. The cases
 * run on the local board: they prove the extension's translation, while what each event means is
 * the pi row's unit cases.
 */

const { builder, critic } = MEMBERS;
const EXTENSION = path.join(doorPath('pi'), 'board-extension.mjs');
/** pi's recorded events, in the order pi gave them for one prompt, from the session's start to its quit. */
const ONE_PROMPT = ['session_start', 'agent_start', 'turn_start', 'message_start', 'turn_end', 'agent_settled', 'session_shutdown'];
/**
 * How many commands the extension runs for each event of `ONE_PROMPT`: none for `turn_end`, which pi runs straight
 * before the next model call's `turn_start`; two for `agent_settled`, which ends the turn, recorded and then a receiver;
 * one for each other.
 */
const COMMANDS_RUN = { session_start: 1, agent_start: 1, turn_start: 1, message_start: 1, turn_end: 0, agent_settled: 2, session_shutdown: 1 };
const NOWHERE = '/nowhere/config.json';
const scratch = scratchFolders('board-pi-');

/** The process environment, less what would name a member or a board, with `env` over it. */
function piEnv(env) {
  const { BOARD_MEMBER, BOARD_CONFIG, ...rest } = process.env;
  return { ...rest, ...env };
}

const sessions = [];
const startPi = async (env) => {
  const pi = await startPiSession({ extension: EXTENSION, env: piEnv(env) });
  sessions.push(pi);
  return pi;
};
afterEach(async () => {
  for (const pi of sessions.splice(0)) await pi.stop();
});

/** The process ids of the board's commands named by `pattern` that the extension started in `pi`'s session and that still run; the host's own watcher, also its child, is not one. */
function itsCommands(pi, pattern = 'board-[a-z]+\\.mjs') {
  try {
    return execFileSync('pgrep', ['-P', String(pi.pid), '-f', pattern], { encoding: 'utf8' }).trim().split('\n').map(Number);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}
const noneOfItsCommandsRun = (pi) => itsCommands(pi).length === 0;
const itsReceivers = (pi) => itsCommands(pi, 'board-receive\\.mjs');

test("A27 without BOARD_MEMBER the extension touches no board: each of pi's recorded events resolves, and it tells the user nothing and sends nothing", async ({ signal }) => {
  const pi = await startPi({ BOARD_CONFIG: NOWHERE });
  for (const recording of ONE_PROMPT) await pi.replay(recording);
  await eventually(signal, () => noneOfItsCommandsRun(pi), (ended) => ended, 'the commands the extension ran end');
  assert.deepEqual(pi.said, []);
});

test("A27 with a board that refuses, each command the extension runs for pi's recorded events tells the user the refusal as an error, naming the board's configuration, and every event resolves", async ({ signal }) => {
  const pi = await startPi({ BOARD_MEMBER: critic, BOARD_CONFIG: NOWHERE });
  let commands = 0;
  for (const recording of ONE_PROMPT) {
    await pi.replay(recording);
    commands += COMMANDS_RUN[recording];
    await eventually(signal, () => pi.said.length, (told) => told === commands, `the refusal of each command run for ${recording} is told`);
  }
  for (const told of pi.said) assert.deepEqual([told.type, told.notified.includes(NOWHERE)], ['error', true], JSON.stringify(told));
});

describe('the pi extension on a local board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(async () => {
    for (const pi of sessions.splice(0)) await pi.stop();
    await board.close();
  });

  const onTheBoard = (env = {}) => startPi(envOver({ ...board.envOf(critic), BOARD_MEMBER: critic }, env));
  const stateOf = async () => (await board.run(['state', critic])).value;
  const listening = (signal) => eventually(signal, stateOf, ({ state }) => state === 'listening', "the session's receiver arms");
  /** A user message with `text`, as pi gives it when it enters the conversation. */
  const userMessage = (recording, text) => ({ message: { ...recordingOf('pi', recording).event.message, content: [{ type: 'text', text }] } });

  test("A26 each recorded event the pi row maps writes its meaning through the extension: agent_start starts the turn, turn_start keeps its start, and agent_settled ends it", async ({ signal }) => {
    const pi = await onTheBoard();
    await pi.replay('session_start');
    await listening(signal);
    await pi.replay('agent_start');
    const { state, since } = await stateOf();
    assert.equal(state, 'working');
    await pi.replay('turn_start');
    assert.deepEqual([(await stateOf()).state, (await stateOf()).since], ['working', since]);
    await pi.replay('agent_settled');
    await listening(signal);
  });

  test("P-STATE the session_shutdown pi runs as it quits records the end of the pi process, so its member reads offline, and one for /reload, after which pi goes on, records none and ends the session's receiver", async ({ signal }) => {
    const pi = await onTheBoard();
    await pi.replay('session_start');
    await listening(signal);
    await pi.replay('session_shutdown-reload');
    assert.equal((await board.memberRecord(critic)).ended, undefined);
    await eventually(signal, () => noneOfItsCommandsRun(pi), (ended) => ended, 'the receiver the extension ran ends');
    await pi.replay('session_start', { reason: 'reload' });
    await listening(signal);
    await pi.replay('session_shutdown');
    assert.deepEqual([(await board.memberRecord(critic)).ended !== undefined, (await stateOf()).state], [true, 'offline']);
  });

  test("A28 the built pi extension, loaded by a host that replays pi's recorded events, is woken, marks read and writes its turn events", async ({ signal }) => {
    const pi = await onTheBoard();
    await pi.replay('session_start');
    await listening(signal);
    const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'the build is green']);
    const [wake] = await eventually(signal, () => pi.said, (told) => told.length > 0, 'the receiver wakes the session');
    assert.deepEqual([wake.options, wake.sent.includes('the build is green')], [{ deliverAs: 'followUp' }, true]);
    await pi.replay('agent_start');
    assert.equal((await stateOf()).state, 'working');
    await pi.replay('turn_start');
    await pi.replay('message_start-followUp', userMessage('message_start-followUp', wake.sent));
    await eventually(signal, async () => (await board.run(['facts', posted.id, '--as', critic])).value.read, (read) => typeof read === 'string', 'the wake is marked read as it enters the conversation');
    await pi.replay('turn_end');
    await pi.replay('agent_settled');
    await listening(signal);
  });

  test("a session_start whose reason starts a new run, as /resume's does, has the receiver hand the session again a wake its earlier run was sent and did not read", async ({ signal }) => {
    const pi = await onTheBoard();
    await pi.replay('session_start');
    await listening(signal);
    await board.run(['post', '--from', builder, '--to', critic, 'still unread']);
    await eventually(signal, () => pi.said, (told) => told.length === 1, 'the receiver wakes the session');
    await pi.replay('session_shutdown', { reason: 'resume' });
    await pi.replay('session_start', { reason: 'resume' });
    const [, again] = await eventually(signal, () => pi.said, (told) => told.length === 2, "the new run's receiver wakes the session again");
    assert.ok(again.sent.includes('still unread'), JSON.stringify(again));
  });

  test("a system message entering the conversation, as pi 1.10.0's system prompt does, starts no receiver: the session's receiver goes on", async ({ signal }) => {
    const pi = await onTheBoard();
    await pi.replay('session_start');
    await listening(signal);
    const receivers = itsReceivers(pi);
    await pi.replay('message_start-system');
    assert.deepEqual([receivers.length, itsReceivers(pi)], [1, receivers]);
  });

  test("at pi's quit the extension stops the session's receivers before it records the end, so a board slow to record it holds none of them", async (t) => {
    const slow = await slowBoardAtShutdown(await scratch());
    t.after(slow.close);
    const pi = await onTheBoard(slow.env);
    await pi.replay('session_start');
    await listening(t.signal);
    const [receiver] = itsReceivers(pi);
    const shutDown = pi.replay('session_shutdown');
    await eventually(t.signal, slow.stopped, (stopped) => stopped.includes(receiver), 'the receiver is asked to stop while the end waits on the board');
    await slow.letGo(t.signal);
    await shutDown;
    assert.equal((await stateOf()).state, 'offline');
  });

  test("pi, once its session has quit and its input ended, exits without waiting for a receiver that does not stop", async (t) => {
    const slow = await slowBoardAtShutdown(await scratch());
    t.after(slow.close);
    const pi = await onTheBoard(slow.env);
    await pi.replay('session_start');
    await listening(t.signal);
    const shutDown = pi.replay('session_shutdown');
    await slow.letGo(t.signal);
    await shutDown;
    assert.equal((await slow.stopped()).length, 1);
    pi.endInput();
    await settles(t.signal, pi.exited, 'the host exits while the receiver it asked to stop still runs');
  });

  test("a receiver ended by a signal the extension did not send is told to the user as an error naming the signal", async ({ signal }) => {
    const pi = await onTheBoard();
    await pi.replay('session_start');
    await listening(signal);
    process.kill(itsReceivers(pi)[0], 'SIGKILL');
    const [told] = await eventually(signal, () => pi.said, (said) => said.length > 0, 'the ended receiver is told');
    assert.deepEqual([told.type, /SIGKILL/.test(told.notified)], ['error', true], JSON.stringify(told));
  });
});

describe('the pi extension in real pi, run in print mode against the scripted model', { skip: installedHarness('pi').leftOut }, () => {
  let board;
  let harness;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    harness = await startRealHarness('pi', { program: installedHarness('pi').program, root: await scratch(), member: critic, boardEnvironment: board.envOf(), boardFolder: board.folder });
  });
  afterEach(() => allInTurn([() => harness?.close(), () => board?.close(), () => harness?.nothingLeftRunning()]));

  test("pi run in print mode, which quits straight after its turn, leaves its member's turn ended, recorded by the extension rather than by a receiver its quit stops", async () => {
    await harness.print('hello');
    assert.equal(harness.model.turns.length > 0, true, 'pi asked the scripted model for its turn');
    const { turn, turnSince, layerChangedAt } = (await board.memberRecord(critic)) ?? {};
    assert.deepEqual([turn, layerChangedAt !== undefined, turnSince === layerChangedAt], ['out', true, true], 'the turn was recorded, and its end was the last of its events');
  });
});
