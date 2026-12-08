import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_LEASES } from '../../src/timing.mjs';
import { GRANTS, MEMBERS } from './members.mjs';
import { eventually } from '../local/board-factory.mjs';

const { builder, critic } = MEMBERS;
/** Long enough for a forwarder's record to lapse once its forwarder no longer renews it. */
const LAPSE_MS = DEFAULT_LEASES.forwarder + 500;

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

    test('a post with no forwarder running answers queued with its id, exit 0, and is delivered once a forwarder runs', async ({ signal }) => {
      const { status, value } = await post('anyone?');
      assert.deepEqual([status, value.queued, typeof value.id, value.thread], [0, 'no-forwarder', 'string', undefined]);
      await board.start();
      await eventually(signal, () => board.run(['facts', value.id, '--as', critic]), ({ value: facts }) => typeof facts.delivered === 'string');
      assert.deepEqual((await listenAll()).map(({ id, text }) => [id, text]), [[value.id, 'anyone?']]);
    });

    test('a post under its own id is delivered once, however often it is posted, and a different post under that id is refused id-reused', async () => {
      await board.start();
      const id = '01ARYZ6S41TSV4RRFFQ69G5FAV';
      const own = (text) => board.run(['post', '--from', builder, '--to', critic, '--id', id, text]);
      const first = await own('once');
      assert.deepEqual([first.status, first.value.id, typeof first.value.thread], [0, id, 'string']);
      const again = await own('once');
      assert.deepEqual([again.status, again.value], [0, first.value]);
      const other = await own('something else');
      assert.deepEqual([other.status, other.value.refused, other.value.id], [1, 'id-reused', undefined]);
      assert.deepEqual((await listenAll()).map((message) => [message.id, message.text]), [[id, 'once']]);
    });

    test('a post retried under its own id with other text while it is queued is refused id-reused, and the first text is delivered', async ({ signal }) => {
      const id = '01ARYZ6S41TSV4RRFFQ69G5FAW';
      const own = (text) => board.run(['post', '--from', builder, '--to', critic, '--id', id, text]);
      const first = await own('the first text');
      assert.deepEqual([first.status, first.value.queued], [0, 'no-forwarder']);
      const retried = await own('other text');
      assert.deepEqual([retried.status, retried.value.refused], [1, 'id-reused']);
      await board.start();
      await eventually(signal, () => board.run(['facts', id, '--as', critic]), ({ value: facts }) => typeof facts.delivered === 'string');
      assert.deepEqual((await listenAll()).map((message) => [message.id, message.text]), [[id, 'the first text']]);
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

  describe('A13 a post waits for a forwarder whose record is live, however slow it is', () => {
    let board;
    beforeEach(async () => {
      board = await newBoard({ leases: { forwarder: 3_600_000 } });
      await board.grant(GRANTS);
    });
    afterEach(() => board.close());

    test('a post made while the forwarder is stopped is delivered once it goes on, not answered queued', async ({ signal }) => {
      await board.start();
      const resume = await board.pauseForwarders();
      const posting = board.run(['post', '--from', builder, '--to', critic, 'waits']);
      await resume();
      const { status, value } = await posting;
      assert.deepEqual([status, value.queued, typeof value.thread], [0, undefined, 'string']);
      await eventually(signal, () => board.run(['facts', value.id, '--as', critic]), ({ value: facts }) => typeof facts.delivered === 'string');
    });
  });
}
