import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { GRANTS, MEMBERS, freshBoardForEachTest } from './members.mjs';
import { RECORDER, RECORDER_GRANTS, recordOnce, recordWatching, removeView, viewTables, viewTablesIfBuilt } from './recorder.mjs';
import { eventually } from '../local/board-factory.mjs';
import { CASE_MS } from './sessions.mjs';
import { scratchFolders } from '../scratch.mjs';

const { builder, critic, orchestrator } = MEMBERS;
/** A member only its own grants table defines, so a slip in that table concerns it alone. */
const LEAD = 'run/lead';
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

    test("a watching recorder goes on through a grants table the board refuses, and records that table's member again once it is put right", { timeout: CASE_MS }, async (t) => {
      await board().grant({ members: { [LEAD]: { address: [builder] } } }, 'lead');
      await board().grant({ members: { [RECORDER]: { read: [...Object.values(MEMBERS), LEAD] } } }, 'recorder');
      const view = await viewFile();
      const stop = recordWatching(board(), view);
      t.after(stop);
      const recorded = (ids) => eventually(t.signal, async () => (viewTablesIfBuilt(view)?.messages ?? []).map(({ id }) => id), (held) => ids.every((id) => held.includes(id)), `the view holds ${ids.join(', ')}`);
      const fromLead = await board().run(['post', '--from', LEAD, '--to', builder, 'before the slip']);
      await recorded([fromLead.value.id]);
      await board().writeGrantsText('lead', JSON.stringify({ members: { [LEAD]: { address: [builder], write: [builder] } } }));
      const during = await board().run(['post', '--from', builder, '--to', critic, 'during the slip']);
      assert.equal(during.status, 0, JSON.stringify(during.value));
      await recorded([during.value.id]);
      await board().writeGrantsText('lead', JSON.stringify({ members: { [LEAD]: { address: [builder] } } }));
      const after = await eventually(t.signal, () => board().run(['post', '--from', LEAD, '--to', builder, 'after the slip']), (posted) => posted.status === 0);
      await recorded([fromLead.value.id, during.value.id, after.value.id]);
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
