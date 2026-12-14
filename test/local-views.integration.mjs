import { describe, test, beforeEach, afterEach, eventually, settles } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { boardFiles } from './local/board-files.mjs';
import { startForwarderStoppingBeforeTheMark, startStoppedReader } from './local/stopped-reader.mjs';
import { isStopped, startSupervised } from './run-board.mjs';
import { commandPath } from './commands.mjs';
import { MemberId } from '../src/member-id.mjs';

/** The text of a file, or undefined where there is none. */
async function textOf(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** What a started `board` command answered on its standard output, once it has exited. */
async function answerOf(started) {
  const chunks = [];
  started.supervisor.stdout.on('data', (chunk) => chunks.push(chunk));
  await started.exited;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

describe("the local board's published views, which members read in place of the record", () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  const post = (text) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text]);
  const views = () => path.join(board.folder, 'views');

  test('a member paused while it reads holds back no delivery', async (t) => {
    await board.start();
    const { value: before } = await post('before the reader stops');
    await boardFiles(board.folder, t.signal).published();
    const reader = await startStoppedReader(board, ['facts', before.id, '--as', MEMBERS.critic]);
    try {
      await eventually(t.signal, () => isStopped(reader.pid), Boolean, 'the reader stops inside its read of the board');
      const { value: during } = await settles(t.signal, post('while the reader is stopped'), 'a post answered while a reader is stopped inside its read');
      assert.deepEqual([typeof during.thread, during.queued], ['string', undefined], 'the post is answered recorded, not queued');
      const { value: facts } = await board.run(['facts', during.id, '--as', MEMBERS.critic]);
      assert.equal(typeof facts.delivered, 'string');
    } finally {
      reader.kill('SIGCONT');
      await reader.stop();
    }
  });

  test("a post is answered recorded only once every member's views show it: not while its publication is held before the mark", async (t) => {
    await board.allowForwarders();
    const forwarder = await startForwarderStoppingBeforeTheMark(board);
    const posting = await startSupervised(process.execPath, [commandPath('board'), 'post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'shown to every member'], { env: board.envOf(), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await eventually(t.signal, () => isStopped(forwarder.pid), Boolean, 'the forwarder stops as it is about to move the mark');
      const [link] = await readdir(path.join(views(), 'messages'));
      const id = link.split('.')[0];
      const critic = MemberId.parse(MEMBERS.critic);
      assert.deepEqual(await readdir(path.join(views(), 'members', ...critic.toPath(), '.heads')), ['1'], "the critic's head for the commit is written");
      const { value: shown } = await board.run(['show', id, '--as', MEMBERS.builder]);
      assert.deepEqual([shown.refused, posting.supervisor.exitCode], ['unknown-message', null], 'while the mark does not cover the post, no member is shown it and its post is not answered');
      forwarder.kill('SIGCONT');
      const answer = await settles(t.signal, answerOf(posting), 'the post is answered once the mark moves');
      assert.deepEqual([answer.id, typeof answer.thread], [id, 'string'], 'the post is answered recorded');
      const { value: facts } = await board.run(['facts', id, '--as', MEMBERS.critic]);
      assert.equal(typeof facts.delivered, 'string', 'the recipient is shown the post delivered');
    } finally {
      forwarder.kill('SIGCONT');
      await forwarder.stop();
      await posting.stop();
    }
  });
});
