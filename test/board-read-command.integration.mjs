import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { runCommand } from './support/places/run-board.mjs';
import { frameShown } from './support/values/frames.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of `board-read`, the read door a Codex session's prompt-side hook runs. Its case
 * runs on the local board: it proves the command's translation of the event, which is the same on
 * every board, while what differs between boards, how a read is recorded and how one not decided by
 * the command's time limit is left with the board, is the board port suite's.
 */

const { builder, critic } = MEMBERS;

/** A message as a session is shown it on the local board, its sender's entry naming no user. */
const frameOf = (posted, text) => frameShown(posted, { from: builder, text, verifiedBy: 'grants-alone' });

describe('board-read on a local board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test("A4 fed Codex's UserPromptSubmit, whose prompt shows a message, it writes read for that message, printing nothing, as Codex takes a hook's output", async () => {
    const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'read me']);
    const prompt = `the session's prompt: ${frameOf(posted, 'read me')}`;
    const { status, stdout } = await runCommand('board-read', ['--as', critic, '--harness', 'codex'], board.envOf(critic), { stdin: harnessEvent('codex', 'UserPromptSubmit', { prompt }) });
    assert.deepEqual([status, stdout], [0, '']);
    assert.equal(typeof (await board.run(['facts', posted.id, '--as', critic])).value.read, 'string');
  });
});
