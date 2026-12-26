import { describe, test, afterEach, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { recordOnce, recordWatching, removeView, threadFromView, traceReceiver, viewTables, viewTablesIfReadable } from '../support/places/recorder.mjs';
import { scratchFolders } from '../support/places/scratch.mjs';
import { GRANTS, MEMBERS, RECORDER_GRANTS } from '../support/values/members.mjs';

const { builder, critic, orchestrator } = MEMBERS;
const newScratch = scratchFolders('board-recorder-flow-');
const boards = flowBoards();

/** Posts a thread of three, a question, its answer and a reply to that, with a post on another thread between them. */
async function threadOfThree(board) {
  const question = await board.run(['post', '--from', builder, '--to', critic, 'shall I start?']);
  await board.run(['post', '--from', orchestrator, '--to', critic, 'another thread']);
  const answer = await board.run(['post', '--from', critic, '--to', builder, '--reply-to', question.value.id, 'start']);
  const reply = await board.run(['post', '--from', builder, '--to', critic, '--reply-to', answer.value.id, 'started']);
  return { thread: question.value.id, ids: [question.value.id, answer.value.id, reply.value.id] };
}

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`the recorder, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());
    const opened = async () => {
      board = await openBoard();
      await board.grant(GRANTS);
      await board.grant(RECORDER_GRANTS, 'recorder');
      await board.start();
      return board;
    };
    const viewFile = async () => path.join(await newScratch(), 'board.sqlite');

    test('A11 a thread of three posted while the recorder watches is found in the view by its thread id, in order', async ({ signal }) => {
      const on = await opened();
      const view = await viewFile();
      const stopRecording = await recordWatching(on, view);
      try {
        const { thread, ids } = await threadOfThree(on);
        const found = await eventually(signal, () => (viewTablesIfReadable(view) === undefined ? [] : threadFromView(view, thread)), (rows) => rows.length === ids.length, 'the view holds the whole thread');
        assert.deepEqual(found, ids);
      } finally {
        await stopRecording();
      }
    });

    test("A11 a recorder given a trace receiver sends it one span for each message, those of a thread carrying the thread's id as their conversation, and spans of its facts beside them", async () => {
      const on = await opened();
      const receiver = await traceReceiver();
      try {
        const { thread, ids } = await threadOfThree(on);
        const recorded = await recordOnce(on, { view: await viewFile(), env: { BOARD_OTLP_ENDPOINT: receiver.endpoint } });
        assert.equal(recorded.status, 0, JSON.stringify(recorded.lines));
        const spans = receiver.spans();
        const attribute = (span, key) => span.attributes.find((one) => one.key === key)?.value.stringValue;
        const ofThread = spans.filter((span) => attribute(span, 'gen_ai.conversation.id') === thread);
        const messageSpans = spans.filter(({ name }) => name === 'board message');
        assert.deepEqual([messageSpans.length, ofThread.map((span) => attribute(span, 'board.message.id')).sort()], [ids.length + 1, [...ids].sort()]);
        assert.ok(spans.length > messageSpans.length, "the facts' spans arrive beside the messages'");
      } finally {
        await receiver.close();
      }
    });

    test("A10 a view deleted is rebuilt by a fresh recorder into the same tables, the messages and their facts, a moved message in the thread it was moved to", async () => {
      const on = await opened();
      const { ids } = await threadOfThree(on);
      assert.equal((await on.run(['read', ids[0], '--as', critic])).status, 0);
      assert.equal((await on.run(['file', ids[2], 'new', '--as', builder])).status, 0);
      const view = await viewFile();
      const recorded = await recordOnce(on, { view });
      assert.equal(recorded.status, 0, JSON.stringify(recorded.lines));
      const before = viewTables(view);
      assert.ok(ids.every((id) => before.messages.some((message) => message.id === id)), JSON.stringify(before.messages));
      assert.deepEqual(before.facts.filter(({ message }) => message === ids[0]).map(({ kind: fact }) => fact), ['answered', 'delivered', 'read']);
      assert.deepEqual([threadFromView(view, ids[0]), threadFromView(view, ids[2])], [ids.slice(0, 2), ids.slice(2)]);
      await removeView(view);
      const rebuilt = await recordOnce(on, { view });
      assert.equal(rebuilt.status, 0, JSON.stringify(rebuilt.lines));
      assert.deepEqual(viewTables(view), before);
    });
  });
}
