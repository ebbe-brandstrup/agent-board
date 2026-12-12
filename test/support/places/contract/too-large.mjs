import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';

const { builder, critic } = MEMBERS;
const MIB = 1024 * 1024;

/** A post's text is at most 1 MiB of UTF-8, the same on every adapter. */
export function tooLarge(newBoard) {
  describe('a post larger than 1 MiB is refused as too-large', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('a text one byte over 1 MiB, read from standard input, is refused as too-large', async () => {
      const { status, value } = await board().run(['post', '--from', builder, '--to', critic, '-'], { stdin: `${'é'.repeat(MIB / 2)}a` });
      assert.deepEqual([status, value.refused], [1, 'too-large']);
      assert.deepEqual((await board().run(['listen', '--as', critic, '--timeout', '300'])).value, { none: true });
    });

    test('a text of exactly 1 MiB is delivered whole', async () => {
      const text = 'é'.repeat(MIB / 2);
      const posted = await board().run(['post', '--from', builder, '--to', critic, '-'], { stdin: text });
      assert.equal(posted.status, 0);
      const heard = await board().run(['listen', '--as', critic, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.text === text], [posted.value.id, true]);
    });
  });
}
