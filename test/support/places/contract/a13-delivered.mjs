import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../../../../src/ids.mjs';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { msOfTime } from '../../../../src/time-forms.mjs';

const { builder, critic, outsider } = MEMBERS;

/** A command's answer with the message id it names written as `<id>`, so answers about two ids compare. */
export const answerWithoutId = ({ status, value }, id) => ({ status, value: JSON.parse(JSON.stringify(value).replaceAll(id, '<id>')) });

/** Asserts that a read of `id` by a member that may not read it answers exactly as a read of an id the board does not hold. */
export async function readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId(board, id) {
  const absent = BoardId.fresh(systemClock).toString();
  const unreadable = await board.run(['read', id, '--as', outsider]);
  const missing = await board.run(['read', absent, '--as', outsider]);
  assert.deepEqual([unreadable.status, unreadable.value.refused], [1, 'unknown-message']);
  assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(missing, absent));
}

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
      await readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId(board(), id);
    });

    test('a message the board does not hold has no facts', async () => {
      assert.deepEqual(await board().run(['facts', BoardId.fresh(systemClock).toString(), '--as', critic]), { status: 0, value: {} });
    });
  });
}
