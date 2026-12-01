import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { GRANTS, MEMBERS, freshBoardForEachTest } from './members.mjs';
import { RECORDER, RECORDER_GRANTS, recordOnce, removeView, viewTables } from './recorder.mjs';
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

    test('a view holding the posts of a member the recorder may no longer read, older than its newest, is refused as bad-view, and is made again without them', async () => {
      const dropped = await board().run(['post', '--from', orchestrator, '--to', critic, 'no longer readable']);
      const kept = await board().run(['post', '--from', builder, '--to', critic, 'still readable']);
      const view = await viewFile();
      assert.equal((await recordOnce(board(), { view })).status, 0);
      assert.deepEqual(viewTables(view).messages.map(({ id }) => id).sort(), [kept.value.id, dropped.value.id].sort());
      await board().grant({ members: { [RECORDER]: { read: [builder, critic] } } }, 'recorder');
      const narrowed = await recordOnce(board(), { view });
      assert.deepEqual([narrowed.status, narrowed.lines.at(-1).refused], [1, 'bad-view'], JSON.stringify(narrowed.lines));
      await removeView(view);
      assert.equal((await recordOnce(board(), { view })).status, 0);
      assert.deepEqual(viewTables(view).messages.map(({ id }) => id), [kept.value.id]);
    });

    test("a recorder pointed at one board reads nothing of another's, and refuses that board's view", async () => {
      const other = await newBoard();
      try {
        await other.grant(GRANTS);
        await other.grant(RECORDER_GRANTS, 'recorder');
        await other.start();
        const elsewhere = await other.run(['post', '--from', builder, '--to', critic, 'on the other board']);
        const here = await board().run(['post', '--from', builder, '--to', critic, 'on this board']);
        const view = await viewFile();
        assert.equal((await recordOnce(board(), { view })).status, 0);
        assert.deepEqual(viewTables(view).messages.map(({ id }) => id), [here.value.id]);
        const crossed = await recordOnce(other, { view });
        assert.deepEqual([crossed.status, crossed.lines.at(-1).refused], [1, 'bad-view'], JSON.stringify(crossed.lines));
        assert.ok(!viewTables(view).messages.some(({ id }) => id === elsewhere.value.id));
      } finally {
        await other.close();
      }
    });
  });
}
