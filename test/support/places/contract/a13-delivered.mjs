import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../../../../src/ids.mjs';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { answerWithoutId } from './show.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { msOfTime } from '../../../../src/time-forms.mjs';

const { orchestrator, builder, critic, outsider } = MEMBERS;

/** A13: posts return once delivered, and delivered and read are facts on the board. */
export function a13Delivered(newBoard) {
  describe('A13 delivered and read are facts on the board', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (...args) => (await board().run(['post', ...args])).value;
    const factsOf = async (id, reader) => (await board().run(['facts', id, '--as', reader])).value;

    test('a post returns its id and thread, and the board shows it delivered', async () => {
      const { status, value } = await board().run(['post', '--from', builder, '--to', critic, 'ready']);
      assert.equal(status, 0);
      assert.deepEqual(Object.keys(value).sort(), ['id', 'thread']);
      assert.equal(value.thread, value.id);
      const facts = await factsOf(value.id, critic);
      assert.deepEqual(Object.keys(facts), ['delivered']);
      assert.ok(!Number.isNaN(msOfTime(facts.delivered)));
    });

    test("a recipient's read is recorded once, and a read by anyone else is refused", async () => {
      const { id } = await post('--from', builder, '--to', critic, 'read me');
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id } });
      const { read } = await factsOf(id, critic);
      assert.equal(typeof read, 'string');
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id } });
      assert.equal((await factsOf(id, builder)).read, read);
      const sender = await board().run(['read', id, '--as', builder]);
      assert.deepEqual([sender.status, sender.value.refused], [1, 'not-granted']);
      await readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId(id);
    });

    /** A read by a member that may not read the message answers exactly as a read of an id the board does not hold. */
    const readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId = async (id) => {
      const absent = BoardId.fresh(systemClock).toString();
      const unreadable = await board().run(['read', id, '--as', outsider]);
      const missing = await board().run(['read', absent, '--as', outsider]);
      assert.deepEqual([unreadable.status, unreadable.value.refused], [1, 'unknown-message']);
      assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(missing, absent));
    };

    const { queuesReads } = newBoard.capabilities;

    test('a read by anyone but its recipient, or of a message the board does not hold, is refused while the board can record nothing', { skip: queuesReads === true ? false : queuesReads }, async () => {
      const { id } = await post('--from', builder, '--to', critic, 'read me later');
      await board().stop();
      const sender = await board().run(['read', id, '--as', builder]);
      const unknown = await board().run(['read', BoardId.fresh(systemClock).toString(), '--as', critic]);
      assert.deepEqual([sender.status, sender.value.refused, unknown.status, unknown.value.refused], [1, 'not-granted', 1, 'unknown-message']);
      await readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId(id);
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id, queued: 'no-forwarder' } });
    });

    test('a message the board does not hold has no facts', async () => {
      assert.deepEqual(await board().run(['facts', BoardId.fresh(systemClock).toString(), '--as', critic]), { status: 0, value: {} });
    });

    test('the facts of a message its reader may not read are answered exactly as those of a message the board does not hold', async () => {
      const { id } = await post('--from', orchestrator, '--to', critic, 'between us');
      await board().run(['read', id, '--as', critic]);
      const absent = BoardId.fresh(systemClock).toString();
      for (const reader of [builder, outsider]) {
        const unreadable = await board().run(['facts', id, '--as', reader]);
        assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(await board().run(['facts', absent, '--as', reader]), absent), reader);
      }
      assert.deepEqual(Object.keys((await board().run(['facts', id, '--as', orchestrator])).value).sort(), ['delivered', 'read']);
    });
  });
}
