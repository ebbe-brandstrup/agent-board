import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BoardId } from '../../src/ids.mjs';
import { MEMBERS, freshBoardForEachTest } from './members.mjs';

const { orchestrator, builder, critic, outsider } = MEMBERS;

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

    test('a member neither party to the message nor granted its sender’s traffic is refused as not-granted', async () => {
      const { value: posted } = await board().run(['post', '--from', critic, '--to', builder, 'between us']);
      for (const reader of [outsider, orchestrator.replace('orchestrator', 'nobody')]) {
        const { status, value } = await board().run(['show', posted.id, '--as', reader]);
        assert.deepEqual([status, value.refused], [1, 'not-granted'], reader);
        assert.equal(value.text, undefined);
      }
    });

    test('a message the board does not hold is refused as unknown-message', async () => {
      const { status, value } = await board().run(['show', BoardId.fresh().toString(), '--as', critic]);
      assert.deepEqual([status, value.refused], [1, 'unknown-message']);
    });
  });
}
