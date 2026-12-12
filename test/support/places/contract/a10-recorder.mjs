import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { MEMBERS, RECORDER, RECORDER_GRANTS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { recordOnce, removeView, viewTables } from './recorder.mjs';
import { scratchFolders } from '../scratch.mjs';

const { builder, critic, orchestrator } = MEMBERS;
const newScratch = scratchFolders('board-a10-');

/** A10: the recorder's views are derived from the board alone. */
export function a10Recorder(newBoard) {
  describe("A10 the recorder's views are derived from the board alone", () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);
    beforeEach(() => board().grant(RECORDER_GRANTS, 'recorder'));
    const viewFile = async () => path.join(await newScratch(), 'board.sqlite');

    test('a view deleted is rebuilt by a fresh recorder into a table equal to the one before', async () => {
      const asked = await board().run(['post', '--from', builder, '--to', critic, 'ready for review']);
      const answered = await board().run(['post', '--from', critic, '--to', builder, '--reply-to', asked.value.id, 'reviewed']);
      const aside = await board().run(['post', '--from', orchestrator, '--to', builder, 'status?']);
      assert.equal((await board().run(['read', asked.value.id, '--as', critic])).status, 0);
      const view = await viewFile();
      assert.equal((await recordOnce(board(), { view })).status, 0);
      const before = viewTables(view);
      assert.deepEqual(before.messages.map(({ id }) => id).sort(), [asked.value.id, answered.value.id, aside.value.id].sort());
      assert.deepEqual(before.facts.filter(({ message }) => message === asked.value.id).map(({ kind }) => kind), ['answered', 'delivered', 'read']);
      await removeView(view);
      const rebuilt = await recordOnce(board(), { view });
      assert.equal(rebuilt.status, 0, JSON.stringify(rebuilt.lines));
      assert.deepEqual(viewTables(view), before);
    });

    test("the recorder's post is refused, and a recorder whose member may post is refused before it reads", async () => {
      const posted = await board().run(['post', '--from', RECORDER, '--to', builder, 'a word from the recorder']);
      assert.deepEqual([posted.status, posted.value.refused], [1, 'not-granted'], JSON.stringify(posted.value));
      const view = await viewFile();
      const posting = await recordOnce(board(), { member: builder, view });
      assert.deepEqual([posting.status, posting.lines.at(-1).refused], [1, 'may-post'], JSON.stringify(posting.lines));
    });

    test('a member the recorder stops reading keeps what the view recorded of it, and is read on from there once the recorder may read it again', async () => {
      const before = await board().run(['post', '--from', orchestrator, '--to', critic, 'before the narrowing']);
      const kept = await board().run(['post', '--from', builder, '--to', critic, 'still readable']);
      const view = await viewFile();
      assert.equal((await recordOnce(board(), { view })).status, 0);
      await board().grant({ members: { [RECORDER]: { read: [builder, critic] } } }, 'recorder');
      const during = await board().run(['post', '--from', orchestrator, '--to', critic, 'while not readable']);
      const narrowed = await recordOnce(board(), { view });
      assert.equal(narrowed.status, 0, JSON.stringify(narrowed.lines));
      assert.deepEqual(viewTables(view).messages.map(({ id }) => id).sort(), [before.value.id, kept.value.id].sort());
      await board().grant(RECORDER_GRANTS, 'recorder');
      assert.equal((await recordOnce(board(), { view })).status, 0);
      assert.deepEqual(viewTables(view).messages.map(({ id }) => id).sort(), [before.value.id, kept.value.id, during.value.id].sort());
    });
  });
}
