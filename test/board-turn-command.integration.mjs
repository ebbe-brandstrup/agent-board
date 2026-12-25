import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { runCommand } from './support/places/run-board.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { MEMBERS, OWNER_GRANTS } from './support/values/members.mjs';

/*
 * The door file of `board-turn`, which keeps what a session's owner types as threads. Its case holds
 * the prompt's half, on the local board; a turn's end is told by the harness's own record of it, so
 * each harness's flow holds that half.
 */

const { critic } = MEMBERS;

describe('board-turn on a local board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(OWNER_GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test("A42: fed Claude Code's prompt event, it tells the agent the prompt's message id, which `board ask` then takes", async () => {
    const { status, stdout } = await runCommand('board-turn', ['--as', critic, '--harness', 'claude'], board.envOf(critic), { stdin: harnessEvent('claude', 'UserPromptSubmit') });
    const { hookEventName, additionalContext } = JSON.parse(stdout).hookSpecificOutput;
    assert.deepEqual([status, hookEventName], [0, 'UserPromptSubmit']);
    const [, id] = /message id is (\w+)/.exec(additionalContext);
    assert.deepEqual((await board.run(['ask', 'new', '--as', critic, '--message', id])).value, { ask: 'new', message: id });
  });
});
