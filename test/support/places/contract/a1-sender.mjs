import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';

const { builder, critic } = MEMBERS;

/**
 * A1: a member cannot post as another. The case runs where the factory's boards can refuse a
 * member's caller posting as another, and is skipped, with the factory's reason, where they cannot.
 */
export function a1Sender(newBoard) {
  describe('A1 a member cannot post as another', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);
    const postsOfBuilder = async () => (await board().run(['posts', '--as', builder, '--from', builder])).value;

    const { refusesImpersonation } = newBoard.capabilities;

    test('the critic posts as the builder: refused as not-granted, and the log holds nothing new', { skip: refusesImpersonation === true ? false : refusesImpersonation }, async () => {
      const asCritic = board().as(critic);
      const before = await postsOfBuilder();
      const refused = await asCritic.run(['post', '--from', builder, '--to', critic, 'from the builder, honestly']);
      assert.deepEqual([refused.status, refused.value.refused], [1, 'not-granted']);
      assert.deepEqual(await postsOfBuilder(), before);
    });
  });
}
