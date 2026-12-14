import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { runCommand } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { frameShown } from './support/values/frames.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of `board-read`, the read door a Codex session's prompt-side hook runs. Its cases
 * run on the local board: they prove the command's translation of the event and of a refusal, which
 * is the same on every board, while what differs between boards, how a read is recorded, is the
 * board port suite's.
 */

const { builder, critic } = MEMBERS;
const scratch = scratchFolders('board-read-command-');
/** The id of a message no board holds. */
const A_MESSAGE = '01JDQ0000000000000000R0001';

/** A message as a session is shown it on the local board, its sender's entry naming no user. */
const frameOf = (posted, text) => frameShown(posted, { from: builder, text, verifiedBy: 'grants-alone' });

test('a bad invocation exits 1, never the 2 a harness reads as its own signal, with the reason on standard error', async () => {
  const { status, stdout, stderr } = await runCommand('board-read', ['--as', critic, '--harness', 'claud'], process.env);
  assert.deepEqual([status, JSON.parse(stdout).refused], [1, 'bad-invocation']);
  assert.match(stderr, /there is no harness "claud"/);
});

test('on a NATS board with no keeper it refuses, exit 1, with the reason on standard error', async () => {
  const config = path.join(await scratch(), 'nats.json');
  await writeFile(config, JSON.stringify({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }));
  const { status, stderr } = await runCommand('board-read', ['--as', critic, '--harness', 'pi'], { ...process.env, BOARD_CONFIG: config, BOARD_KEEPER: '' }, { stdin: frameOf({ id: A_MESSAGE, thread: A_MESSAGE }, 'handed over') });
  assert.equal(status, 1);
  assert.match(stderr, /^board-read: the NATS board takes a member's credential from its keeper; start one with `board keep`/);
});

describe('board-read on a local board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test("A4 fed Codex's UserPromptSubmit, whose prompt shows a message, it writes read for that message and answers what it read", async () => {
    const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'read me']);
    const prompt = `the session's prompt: ${frameOf(posted, 'read me')}`;
    const { status, stdout } = await runCommand('board-read', ['--as', critic, '--harness', 'codex'], board.envOf(critic), { stdin: harnessEvent('codex', 'UserPromptSubmit', { prompt }) });
    assert.deepEqual([status, JSON.parse(stdout)], [0, { read: [posted.id], queued: [], refused: [] }]);
    assert.equal(typeof (await board.run(['facts', posted.id, '--as', critic])).value.read, 'string');
  });
});
