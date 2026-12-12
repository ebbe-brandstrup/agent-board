import { describe, test, beforeEach, afterEach } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';

const { builder, critic } = MEMBERS;

/** A3: a post made while the recipient is offline is handed over once when it listens. */
export function a3Offline(newBoard) {
  describe('A3 posts made while the recipient is offline are handed over once, in order', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('three posts with no listener are yielded by three listens in order, then none', async () => {
      const posted = [];
      for (const text of ['one', 'two', 'three']) posted.push((await board().run(['post', '--from', builder, '--to', critic, text])).value);
      const heard = [];
      for (let index = 0; index < 3; index += 1) heard.push(await board().run(['listen', '--as', critic, '--timeout', '2000']));
      assert.deepEqual(heard.map(({ status }) => status), [0, 0, 0]);
      assert.deepEqual(heard.map(({ value }) => value), posted.map(({ id, thread }, index) => ({ id, from: builder, thread, text: ['one', 'two', 'three'][index], verifiedBy: newBoard.verifiesSenders.withoutUser })));
      assert.deepEqual(await board().run(['listen', '--as', critic, '--timeout', '300']), { status: 0, value: { none: true } });
    });
  });
}
