import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIVENESS_FLOOR_MS } from '../../src/forwarder/liveness.mjs';
import { DECISION_BOUND_MS } from '../../src/forwarder/submission.mjs';
import { GRANTS, MEMBERS } from './members.mjs';
import { eventually } from '../local/board-factory.mjs';

const { builder, critic } = MEMBERS;
/** Long enough for a forwarder's record to lapse once its forwarder no longer renews it. */
const LAPSE_MS = LIVENESS_FLOOR_MS + 500;

/** A13, the writer's part: each board has one writer, and a post reaches the board once whatever its writers do. */
export function forwarders(newBoard) {
  describe('A13 the forwarder writes the board, and each post reaches it once', () => {
    let board;
    beforeEach(async () => {
      board = await newBoard();
      await board.grant(GRANTS);
    });
    afterEach(() => board.close());
    const post = (text) => board.run(['post', '--from', builder, '--to', critic, text]);
    const listenAll = async () => {
      const heard = [];
      for (;;) {
        const { value } = await board.run(['listen', '--as', critic, '--timeout', '1500']);
        if (value.none) return heard;
        heard.push(value);
      }
    };

    test('a post with no forwarder running is refused as no-board at once, with no id, and nothing reaches the board', async () => {
      const started = Date.now();
      const { status, value } = await post('anyone?');
      assert.deepEqual([status, value.refused, value.id], [1, 'no-board', undefined]);
      assert.ok(Date.now() - started < DECISION_BOUND_MS, `${Date.now() - started} ms`);
      await board.start();
      assert.deepEqual(await listenAll(), []);
    });

    test('a post the forwarder does not take within its bound is refused as no-board with its id, and is delivered once the forwarder takes it', async ({ signal }) => {
      await board.start();
      const resume = await board.pauseForwarders();
      const { status, value } = await post('queued');
      await resume();
      assert.deepEqual([status, value.refused, typeof value.id], [1, 'no-board', 'string']);
      assert.match(value.why, /may be on the board/);
      await eventually(signal, () => board.run(['facts', value.id, '--as', critic]), ({ value: facts }) => typeof facts.delivered === 'string');
      assert.deepEqual((await listenAll()).map(({ id, text }) => [id, text]), [[value.id, 'queued']]);
    });

    test('two forwarders running at once hand each post over once, and the board shows each delivered', async () => {
      await board.start();
      const resumeFirst = await board.pauseForwarders();
      await sleep(LAPSE_MS);
      await board.start();
      await resumeFirst();
      const posted = await Promise.all(Array.from({ length: 8 }, (_, index) => post(`post ${index}`)));
      assert.deepEqual(posted.map(({ status }) => status), Array(8).fill(0), JSON.stringify(posted.map(({ value }) => value)));
      const heard = (await listenAll()).map(({ id }) => id);
      assert.deepEqual([...heard].sort(), posted.map(({ value }) => value.id).sort());
      for (const id of heard) assert.equal(typeof (await board.run(['facts', id, '--as', critic])).value.delivered, 'string', id);
    });

    test('a forwarder killed while posts wait for it, and another started, hands every one of them over', async () => {
      await board.start();
      const resume = await board.pauseForwarders();
      const posting = Promise.all(Array.from({ length: 6 }, (_, index) => post(`in flight ${index}`)));
      await sleep(200);
      await resume();
      await board.killForwarders();
      const posted = await posting;
      await sleep(LAPSE_MS);
      await board.start();
      const ids = posted.map(({ value }) => value.id);
      assert.ok(ids.every((id) => typeof id === 'string'), JSON.stringify(posted.map(({ value }) => value)));
      const heard = (await listenAll()).map(({ id }) => id);
      assert.deepEqual([...heard].sort(), [...ids].sort());
    });
  });
}
