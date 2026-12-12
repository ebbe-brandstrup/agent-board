import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';

const { builder, critic } = MEMBERS;
const MIB = 1024 * 1024;

/** A post whose text is exactly 1 MiB of UTF-8 reaches its recipient whole, on every adapter. */
export function tooLarge(newBoard) {
  describe('a post of exactly 1 MiB is delivered whole', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('a text of exactly 1 MiB is delivered whole', async () => {
      const text = 'é'.repeat(MIB / 2);
      const posted = await board().run(['post', '--from', builder, '--to', critic, '-'], { stdin: text });
      assert.equal(posted.status, 0);
      const heard = await board().run(['listen', '--as', critic, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.text === text], [posted.value.id, true]);
    });
  });
}
