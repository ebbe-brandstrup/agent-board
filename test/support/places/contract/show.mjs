import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../../../../src/ids.mjs';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';

const { orchestrator, builder, critic, outsider } = MEMBERS;

/** A command's answer with the message id it names written as `<id>`, so answers about two ids compare. */
export const answerWithoutId = ({ status, value }, id) => ({ status, value: JSON.parse(JSON.stringify(value).replaceAll(id, '<id>')) });

/** A message is shown whole, by its id, to whom the grants let read it. */
export function showMessage(newBoard) {
  describe('board show: one message by its id, under the reader’s grants', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('its recipient, its sender and a reader granted the sender’s traffic are shown the whole message', async () => {
      const { value: posted } = await board().run(['post', '--from', builder, '--to', orchestrator, 'the whole text']);
      for (const reader of [orchestrator, builder, critic]) {
        const { status, value } = await board().run(['show', posted.id, '--as', reader]);
        assert.equal(status, 0, reader);
        assert.deepEqual([value.id, value.from, value.to, value.thread, value.text], [posted.id, builder, orchestrator, posted.thread, 'the whole text'], reader);
      }
    });

    test('a member neither party to the message nor granted its sender’s traffic is answered exactly as for an id the board does not hold', async () => {
      const { value: posted } = await board().run(['post', '--from', critic, '--to', builder, 'between us']);
      const absent = BoardId.fresh(systemClock).toString();
      for (const reader of [outsider, orchestrator.replace('orchestrator', 'nobody')]) {
        const unreadable = await board().run(['show', posted.id, '--as', reader]);
        const missing = await board().run(['show', absent, '--as', reader]);
        assert.equal(unreadable.status, 1, reader);
        assert.equal(unreadable.value.text, undefined, reader);
        assert.deepEqual(answerWithoutId(unreadable, posted.id), answerWithoutId(missing, absent), reader);
      }
      assert.equal((await board().run(['show', posted.id, '--as', outsider])).value.refused, 'unknown-message');
    });

    test('a message the board does not hold is refused as unknown-message', async () => {
      const { status, value } = await board().run(['show', BoardId.fresh(systemClock).toString(), '--as', critic]);
      assert.deepEqual([status, value.refused], [1, 'unknown-message']);
    });
  });
}
