import { describe, test, beforeEach, afterEach, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { MEMBERS, RECORDER_GRANTS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { recordOnce, recordWatching, threadFromView, traceReceiver } from './recorder.mjs';
import { scratchFolders } from '../scratch.mjs';

const { builder, critic, orchestrator } = MEMBERS;
const newScratch = scratchFolders('board-a11-');

/** Posts a thread of three, a question, its answer and a reply to that, with a post on another thread between them. */
async function threadOfThree(board) {
  const question = await board.run(['post', '--from', builder, '--to', critic, 'shall I start?']);
  await board.run(['post', '--from', orchestrator, '--to', critic, 'another thread']);
  const answer = await board.run(['post', '--from', critic, '--to', builder, '--reply-to', question.value.id, 'start']);
  const reply = await board.run(['post', '--from', builder, '--to', critic, '--reply-to', answer.value.id, 'started']);
  return { thread: question.value.id, ids: [question.value.id, answer.value.id, reply.value.id] };
}

/** A11: a thread is readable as it happens. */
export function a11Thread(newBoard) {
  describe('A11 a thread is readable as it happens', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);
    beforeEach(() => board().grant(RECORDER_GRANTS, 'recorder'));

    test('a thread of three posted while the recorder watches returns in order by its thread id from the view', async (t) => {
      const view = path.join(await newScratch(), 'board.sqlite');
      const stop = await recordWatching(board(), view);
      t.after(stop);
      const { thread, ids } = await threadOfThree(board());
      const found = await eventually(t.signal, async () => {
        try {
          return threadFromView(view, thread);
        } catch {
          return [];
        }
      }, (rows) => rows.length === 3);
      assert.deepEqual(found, ids);
    });

    test('the spans sent to a trace receiver carry the thread, one for each message', async (t) => {
      const receiver = await traceReceiver();
      t.after(receiver.close);
      const { thread, ids } = await threadOfThree(board());
      const recorded = await recordOnce(board(), { view: path.join(await newScratch(), 'board.sqlite'), env: { BOARD_OTLP_ENDPOINT: receiver.endpoint } });
      assert.equal(recorded.status, 0, JSON.stringify(recorded.lines));
      const conversation = (span) => span.attributes.find(({ key }) => key === 'gen_ai.conversation.id')?.value.stringValue;
      const ofThread = receiver.spans().filter((span) => conversation(span) === thread);
      assert.deepEqual(ofThread.map((span) => span.attributes.find(({ key }) => key === 'board.message.id').value.stringValue).sort(), [...ids].sort());
      assert.equal(receiver.spans().length, 4);
    });
  });
}
