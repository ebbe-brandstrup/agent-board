import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { MEMBERS, freshBoardForEachTest } from './members.mjs';

const { builder, critic } = MEMBERS;
const TTL = 3000;

/** A7: a member is present while its heartbeat lasts. */
export function a7Presence(newBoard) {
  describe('A7 a member is present while its heartbeat lasts', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('a heartbeat makes its member present until its time to live lapses', async () => {
      const before = Date.now();
      const beat = await board().run(['heartbeat', '--as', critic, '--ttl', String(TTL)]);
      assert.equal(beat.status, 0);
      assert.equal(beat.value.present, true);
      assert.ok(Date.parse(beat.value.until) >= before + TTL, beat.value.until);
      assert.deepEqual((await board().run(['present', critic])).value, { present: true });
      await sleep(TTL + 200);
      assert.deepEqual(await board().run(['present', critic]), { status: 0, value: { present: false } });
    });

    test('once presence lapses, a post to the member is delivered and waits for it', async () => {
      await board().run(['heartbeat', '--as', critic, '--ttl', '1']);
      await sleep(50);
      const plain = await board().run(['post', '--from', builder, '--to', critic, 'for later']);
      assert.equal(plain.status, 0);
      const heard = await board().run(['listen', '--as', critic, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.text], [plain.value.id, 'for later']);
    });
  });
}
