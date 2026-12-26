import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runSingleCommand } from '../src/command.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { STATE } from '../src/receiver/commands.mjs';
import { STEP_WAIT_MS } from '../src/receiver/step-wait.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

const END_TOLD = "agent-board: the end of your turn was not recorded, as the board did not answer by the deadline; others see you working until your turn's claim lapses, unless a later event of yours is recorded first";

/** `board-state` run for Codex's `event`, on a board whose record of a turn event is `recordLayer`; resolves to its answer and how long it took. */
async function stateOn(event, recordLayer, args = []) {
  const clock = virtualClock();
  const port = { recordLayer, memberState: async () => ({ state: 'listening' }), successorOf: async () => undefined };
  const io = { env: {}, clock, readStdin: async () => harnessEvent('codex', event), board: async () => ({ port, timing: timingOf(undefined, clock) }), port: async () => port, eventTime: async () => clock.now(), harnessProcess: async () => undefined };
  const startedAt = clock.now();
  const answer = await runSingleCommand('board-state', STATE, ['--as', 'run/critic', '--harness', 'codex', ...args], io);
  return { ...answer, took: clock.now() - startedAt };
}

const neverAnswers = () => new Promise(() => {});

test("board-state on a board that never answers gives up at the step's bound, ends once its output is written, and tells its user what the lost end of the turn leaves", async () => {
  const { exitCode, gaveUp, stdout, took } = await stateOn('Stop', neverAnswers);
  assert.deepEqual([exitCode, gaveUp, took, JSON.parse(stdout)], [0, true, STEP_WAIT_MS, { systemMessage: END_TOLD }]);
});

test("board-state gives up by its own --timeout where that is shorter, as for a hook its harness ends sooner", async () => {
  const { gaveUp, took } = await stateOn('Stop', neverAnswers, ['--timeout', '2500']);
  assert.deepEqual([gaveUp, took], [true, 2500]);
});

test("board-state for an event within a turn tells its user nothing, given up on or refused, and answers the refusal as its value", async () => {
  const givenUp = await stateOn('PreToolUse', neverAnswers);
  assert.deepEqual([givenUp.gaveUp, givenUp.stdout], [true, '']);
  const refused = await stateOn('PreToolUse', async () => { throw new BoardRefusal('no-board', 'the server did not answer'); });
  assert.deepEqual([refused.exitCode, refused.stdout, refused.value], [0, '', { refused: 'no-board', why: 'the server did not answer' }]);
});

test("board-state refused at a turn's end tells its user why", async () => {
  const { exitCode, stdout } = await stateOn('Stop', async () => { throw new BoardRefusal('no-board', 'the server did not answer'); });
  assert.deepEqual([exitCode, JSON.parse(stdout).systemMessage.includes('no-board')], [0, true]);
});
