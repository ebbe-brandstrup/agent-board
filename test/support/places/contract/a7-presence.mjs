import { describe, test, beforeEach, afterEach, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS } from '../../values/members.mjs';
import { freshBoardForEachTest } from './fresh-board.mjs';
import { msOfTime } from '../../../../src/time-forms.mjs';

const { builder, critic } = MEMBERS;
/** A time to live that outlasts any case, and one that has lapsed by the time it is asked of. */
const LONG_TTL_MS = 3_600_000;
const LAPSED_TTL_MS = 1;
const presentOf = async (board) => (await board().run(['present', critic])).value.present;

/** A7: a member is present while its heartbeat lasts. */
export function a7Presence(newBoard) {
  describe('A7 a member is present while its heartbeat lasts', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('a heartbeat makes its member present until its time to live lapses', async ({ signal }) => {
      const beat = await board().run(['heartbeat', '--as', critic, '--ttl', String(LONG_TTL_MS)]);
      assert.equal(beat.status, 0);
      assert.equal(beat.value.present, true);
      assert.ok(!Number.isNaN(msOfTime(beat.value.until)), beat.value.until);
      assert.deepEqual((await board().run(['present', critic])).value, { present: true });
      await board().run(['heartbeat', '--as', critic, '--ttl', String(LAPSED_TTL_MS)]);
      await eventually(signal, () => presentOf(board), (present) => present === false, 'the member is no longer present');
      assert.deepEqual(await board().run(['present', critic]), { status: 0, value: { present: false } });
    });

    test('once presence lapses, a post to the member is delivered and waits for it', async ({ signal }) => {
      await board().run(['heartbeat', '--as', critic, '--ttl', String(LAPSED_TTL_MS)]);
      await eventually(signal, () => presentOf(board), (present) => present === false, 'the member is no longer present');
      const plain = await board().run(['post', '--from', builder, '--to', critic, 'for later']);
      assert.equal(plain.status, 0);
      const heard = await board().run(['listen', '--as', critic, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.text], [plain.value.id, 'for later']);
    });
  });
}
