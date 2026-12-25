import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runSingleCommand } from '../src/command.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { STEP_WAIT_MS } from '../src/receiver/step-wait.mjs';
import { TURN } from '../src/receiver/turn-command.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

/** `board-turn` run for `harness`'s `event`, where opening the board does as `board` does; resolves to its answer, how long it took and how often the board was opened. */
async function turnOn(harness, event, board, args = ['--as', 'run/critic']) {
  const clock = virtualClock();
  let opened = 0;
  const io = { env: {}, clock, readStdin: async () => harnessEvent(harness, event), board: () => { opened += 1; return board(); }, harnessProcess: async () => undefined };
  const startedAt = clock.now();
  const answer = await runSingleCommand('board-turn', TURN, [...args, '--harness', harness], io);
  return { ...answer, took: clock.now() - startedAt, opened };
}

const refusing = (code, why) => async () => { throw new BoardRefusal(code, why); };
const neverAnswers = () => new Promise(() => {});

for (const harness of ['claude', 'codex']) {
  test(`A42: without a member, board-turn on ${harness} opens no board and prints nothing`, async () => {
    const { opened, exitCode, stdout } = await turnOn(harness, 'UserPromptSubmit', neverAnswers, []);
    assert.deepEqual([opened, exitCode, stdout], [0, 0, '']);
  });

  test(`A42: at a prompt, a board ${harness}'s door cannot reach holds the prompt back no longer than the step's bound and leaves the hook's answer valid`, async () => {
    const late = await turnOn(harness, 'UserPromptSubmit', neverAnswers);
    assert.deepEqual([late.exitCode, late.stdout, late.gaveUp, late.took], [0, '', true, STEP_WAIT_MS]);
    const unreached = await turnOn(harness, 'UserPromptSubmit', refusing('no-board', 'not reached'));
    assert.deepEqual([unreached.exitCode, unreached.stdout, unreached.value], [0, '', { kept: false, why: 'not reached' }]);
  });

  test(`A42: at a prompt, a board that refuses for good is told to ${harness}'s user, and the hook's answer stays valid`, async () => {
    const { exitCode, stdout } = await turnOn(harness, 'UserPromptSubmit', refusing('bad-record', 'the turn record is damaged'));
    assert.deepEqual([exitCode, JSON.parse(stdout)], [0, { systemMessage: 'agent-board: board-turn: bad-record: the turn record is damaged' }]);
  });
}

test('an event within a turn opens no board', async () => {
  const { opened, value } = await turnOn('claude', 'PreToolUse', neverAnswers);
  assert.deepEqual([opened, value], [0, { kept: false }]);
});
