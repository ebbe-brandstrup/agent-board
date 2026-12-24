import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { boardFiles } from './support/places/local/board-files.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { runCommand } from './support/places/run-board.mjs';
import { frameShown } from './support/values/frames.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of `board-read`, the read door a Codex session's prompt-side hook runs. Its cases
 * run on the local board: they prove the command's translation of the event, which is the same on
 * every board, while what differs between boards, how a read is recorded, is the
 * board port suite's.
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

  test('with --timeout, a read its forwarder has not decided by then ends the command, its request left on the board, and the forwarder records it once it may', async ({ signal }) => {
    const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'read me']);
    await boardFiles(board.folder, signal).published();
    const letGo = await board.holdDelivery();
    try {
      const { status } = await runCommand('board-read', ['--as', critic, '--harness', 'codex', '--timeout', '1500'], board.envOf(critic), { stdin: harnessEvent('codex', 'UserPromptSubmit', { prompt: frameOf(posted, 'read me') }) });
      assert.deepEqual([status, (await board.run(['facts', posted.id, '--as', critic])).value.read], [0, undefined]);
    } finally {
      await letGo();
    }
    await eventually(signal, async () => (await board.run(['facts', posted.id, '--as', critic])).value.read, (read) => typeof read === 'string', 'the forwarder records the read once it may');
  });

});
