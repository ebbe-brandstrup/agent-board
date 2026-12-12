import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';

const { orchestrator, builder, critic } = MEMBERS;

/** A2: a granted reader reads, and only what it is granted. */
export function a2Reads(newBoard) {
  describe('A2 a granted reader reads, and only what it is granted', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test("a reader granted a member's traffic reads the posts that member sent", async () => {
      const first = await board().run(['post', '--from', builder, '--to', critic, 'ready for review']);
      const second = await board().run(['post', '--from', builder, '--to', orchestrator, 'status: building']);
      await board().run(['post', '--from', critic, '--to', builder, 'from the critic']);
      const { status, value } = await board().run(['posts', '--as', critic, '--from', builder]);
      assert.equal(status, 0);
      assert.deepEqual(value.posts.map(({ id, from, to, text }) => [id, from, to, text]), [
        [first.value.id, builder, critic, 'ready for review'],
        [second.value.id, builder, orchestrator, 'status: building'],
      ]);
    });

    test("a read of a member's traffic the reader is not granted is refused as not-granted", async () => {
      await board().run(['post', '--from', orchestrator, '--to', critic, 'plan']);
      const { status, value } = await board().run(['posts', '--as', critic, '--from', orchestrator]);
      assert.equal(status, 1);
      assert.equal(value.refused, 'not-granted');
    });
  });
}
