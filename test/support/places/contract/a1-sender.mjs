import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';

const { builder, critic, outsider } = MEMBERS;

/**
 * A1: a member cannot post as another, nor to whom its grants do not let it address. The first case
 * runs where the factory's boards can refuse a member's caller posting as another, and is skipped,
 * with the factory's reason, where they cannot.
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

    test('address grants: a post to a member the sender may not address is refused as not-granted, and nothing reaches the board', async () => {
      const refused = await board().run(['post', '--from', builder, '--to', outsider, 'not for you']);
      assert.equal(refused.status, 1);
      assert.equal(refused.value.refused, 'not-granted');
      assert.deepEqual((await board().run(['listen', '--as', outsider, '--timeout', '300'])).value, { none: true });
      assert.deepEqual(await postsOfBuilder(), { posts: [] });
    });

    test('a post by a member that may address no one is refused as not-granted with the board’s own reason', async () => {
      const { status, value } = await board().run(['post', '--from', outsider, '--to', critic, 'hello?']);
      assert.deepEqual([status, value.refused, value.why], [1, 'not-granted', `${outsider} may not post to ${critic}`]);
    });

    test('an undefined sender: a post from a member the tables do not define is refused as not-granted, and nothing reaches the board', async () => {
      const refused = await board().run(['post', '--from', 'run/stranger', '--to', critic, 'trust me']);
      assert.equal(refused.status, 1);
      assert.equal(refused.value.refused, 'not-granted');
      assert.deepEqual((await board().run(['listen', '--as', critic, '--timeout', '300'])).value, { none: true });
    });
  });
}
