import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { MEMBERS, freshBoardForEachTest } from './members.mjs';

const { builder, critic } = MEMBERS;
const TTL = 3000;

/** A7: a sender needing a live listener is refused when none is present. */
export function a7Presence(newBoard) {
  describe('A7 a sender needing a live listener is refused when none is present', () => {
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

    test('once presence lapses, a post requiring a listener is refused as no-listener and a plain post is delivered and waits', async () => {
      await board().run(['heartbeat', '--as', critic, '--ttl', '1']);
      await sleep(50);
      const required = await board().run(['post', '--from', builder, '--to', critic, '--require-listener', 'anyone there?']);
      assert.equal(required.status, 1);
      assert.equal(required.value.refused, 'no-listener');
      const plain = await board().run(['post', '--from', builder, '--to', critic, 'for later']);
      assert.equal(plain.status, 0);
      const heard = await board().run(['listen', '--as', critic, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.text], [plain.value.id, 'for later']);
    });

    test('a post requiring a listener is delivered while its recipient is present', async () => {
      await board().run(['heartbeat', '--as', critic, '--ttl', '60000']);
      const required = await board().run(['post', '--from', builder, '--to', critic, '--require-listener', 'are you there?']);
      assert.equal(required.status, 0);
      assert.equal(typeof required.value.id, 'string');
    });
  });
}
