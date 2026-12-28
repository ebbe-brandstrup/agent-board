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
 * The door file of `board-agy-hook`, the hook command of the agy plugin. Its four sunshine cases
 * feed the recorded agy events (`SessionStart`, `PreInvocation`, `PostInvocation`, `Stop`) across
 * the real command against a local board; the rules behind each event are proven in
 * `test/agy-hooks.test.mjs`.
 */

const { builder, critic } = MEMBERS;
const PLUGIN_ROOT = '/opt/agent-board-agy-plugin';
const nextScratch = scratchFolders('board-agy-hook-');

const frameOf = (posted, text) => frameShown(posted, { from: builder, text, verifiedBy: 'grants-alone' });

describe('board-agy-hook on a local board', () => {
  let board;
  let folder;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    folder = await nextScratch();
  });
  afterEach(() => board.close());

  const hookEnv = () => ({ ...board.envOf(critic), BOARD_MEMBER: critic, PLUGIN_ROOT });
  /** Runs the hook in the board folder, so the `board-turn` it starts apart from itself, which outlives it, works there and ends as the board is closed. */
  const invoke = (name, stdin) => runCommand('board-agy-hook', [name], hookEnv(), { stdin, cwd: board.folder });

  test("fed agy's SessionStart, it prints an injectSteps systemMessage with the member brief and receiver instruction", async () => {
    const transcriptPath = path.join(folder, 'transcript.jsonl');
    const stdin = harnessEvent('agy', 'SessionStart', { artifactDirectoryPath: folder, transcriptPath });
    const { status, stdout, stderr } = await invoke('session-start', stdin);
    assert.deepEqual([status, stderr], [0, '']);
    const parsed = JSON.parse(stdout);
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage;
    assert.equal(typeof message, 'string');
    assert.match(message, /You are run\/critic on the agent board\./);
    assert.match(message, /board-receive\.mjs/);
  });

  test("fed agy's PreInvocation (invocationNum 0), it records the turn's start and prints an injectSteps systemMessage with the member brief and receiver instruction", async () => {
    const transcriptPath = path.join(folder, 'transcript.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi' })}\n`);
    const stdin = harnessEvent('agy', 'PreInvocation', { artifactDirectoryPath: folder, transcriptPath });
    const { status, stdout, stderr } = await invoke('pre-invocation', stdin);
    assert.deepEqual([status, stderr], [0, '']);
    const parsed = JSON.parse(stdout);
    const message = parsed.injectSteps?.[0]?.systemMessage?.systemMessage;
    assert.equal(typeof message, 'string');
    assert.match(message, /You are run\/critic on the agent board\./);
    assert.match(message, /board-receive\.mjs/);
    assert.equal((await board.run(['state', critic])).value.state, 'working');
  });

  test("fed agy's PostInvocation showing a framed message, it marks the message read and prints {}", async () => {
    const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'hello agy']);
    const transcriptPath = path.join(folder, 'transcript.jsonl');
    const step = JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: frameOf(posted, 'hello agy') });
    await writeFile(transcriptPath, `${step}\n`);
    const stdin = harnessEvent('agy', 'PostInvocation', { artifactDirectoryPath: folder, transcriptPath, initialNumSteps: 1 });
    const { status, stdout, stderr } = await invoke('post-invocation', stdin);
    assert.deepEqual([status, stdout, stderr], [0, '{}', '']);
    assert.equal(typeof (await board.run(['facts', posted.id, '--as', critic])).value.read, 'string');
  });

  test("fed agy's Stop while absent, it records the turn's end and prints continue with the receiver instruction", async () => {
    const transcriptPath = path.join(folder, 'transcript.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi' })}\n`);
    const preStdin = harnessEvent('agy', 'PreInvocation', { artifactDirectoryPath: folder, transcriptPath, invocationNum: 1 });
    assert.equal((await invoke('pre-invocation', preStdin)).status, 0);
    assert.equal((await board.run(['state', critic])).value.state, 'working');
    const stdin = harnessEvent('agy', 'Stop', { artifactDirectoryPath: folder, transcriptPath });
    const { status, stdout, stderr } = await invoke('stop', stdin);
    assert.deepEqual([status, stderr], [0, '']);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'continue');
    assert.match(parsed.reason, /board-receive\.mjs/);
    assert.equal((await board.run(['state', critic])).value.state, 'deaf');
  });
});
