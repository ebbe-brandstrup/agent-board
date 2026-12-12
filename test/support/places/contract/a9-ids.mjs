import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { longestMemberId } from '../../../../src/member-id.mjs';

const { builder } = MEMBERS;
const LONGEST = longestMemberId().toString();

/** A9: the longest member id posts, listens and has its facts read. */
export function a9Ids(newBoard) {
  describe('A9 the longest member id posts, listens and has its facts read', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('the longest member id posts, listens and has its facts read', async () => {
      await board().grant({ members: { [LONGEST]: { address: [builder] }, [builder]: { address: [LONGEST] } } }, 'longest');
      const sent = await board().run(['post', '--from', builder, '--to', LONGEST, 'to the longest']);
      assert.equal(sent.status, 0, JSON.stringify(sent.value));
      const heard = await board().run(['listen', '--as', LONGEST, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.from], [sent.value.id, builder]);
      const back = await board().run(['post', '--from', LONGEST, '--to', builder, '--reply-to', sent.value.id, 'from the longest']);
      assert.equal(back.status, 0, JSON.stringify(back.value));
      assert.equal(typeof (await board().run(['facts', sent.value.id, '--as', builder])).value.answered, 'string');
    });
  });
}
