import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { runCommand } from './support/places/run-board.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of `board-state`, the state door a harness's turn events run. Its cases run on the
 * local board: they prove the command's translation of an event into a turn event on the member's
 * record and of its answer, which is the same on every board, while what each event means is the
 * harness row's unit cases, and how a record is written is the board port suite's.
 */

const { critic } = MEMBERS;

test('a bad invocation exits 1, never the 2 a harness reads as its own signal, with the reason on standard error', async () => {
  const { status, stdout, stderr } = await runCommand('board-state', ['--as', critic, '--harness', 'claude'], process.env, { stdin: '{}' });
  assert.deepEqual([status, JSON.parse(stdout).refused], [1, 'bad-invocation']);
  assert.match(stderr, /hook_event_name/);
});

describe('board-state on a local board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  const state = (event) => runCommand('board-state', ['--as', critic, '--harness', 'claude'], board.envOf(critic), { stdin: harnessEvent('claude', event) });

  test("A26 fed Claude Code's PreToolUse, it records that the member's session is in a turn and prints the member working since then", async () => {
    const inTurn = await state('PreToolUse');
    const working = JSON.parse(inTurn.stdout);
    assert.deepEqual([inTurn.status, working.state, typeof working.since], [0, 'working', 'string']);
  });
});
