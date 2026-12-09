import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './members.mjs';
import { eventually } from '../local/board-factory.mjs';

const { builder, critic } = MEMBERS;
/** A forwarder lease short enough to lapse while a case's forwarder is stopped; a case with it accepts a post answered `queued` as well. */
const SHORT_FORWARDER_LEASE_MS = 1000;

/** Everything the critic is handed, once every message for it is delivered: the end is the first listen that finds none. */
async function listenToTheEnd(board) {
  const heard = [];
  for (;;) {
    const { value } = await board.run(['listen', '--as', critic, '--timeout', '1500']);
    if (value.none) return heard;
    heard.push(value);
  }
}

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
    const listenAll = () => listenToTheEnd(board);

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
  });

  describe('A13 a forwarder whose lease lapses is replaced by another, and every post is delivered once', () => {
    let board;
    beforeEach(async () => {
      board = await newBoard({ leases: { forwarder: SHORT_FORWARDER_LEASE_MS } });
      await board.grant(GRANTS);
    });
    afterEach(() => board.close());
    const post = (text) => board.run(['post', '--from', builder, '--to', critic, text]);
    const startsOnceTheFirstLapses = (signal) => eventually(signal, () => board.start().then(() => true, () => false), Boolean, "a second forwarder starts, once the first one's lease has lapsed");
    const eachDelivered = (signal, ids) => Promise.all(ids.map((id) => eventually(signal, () => board.run(['facts', id, '--as', critic]), ({ value }) => typeof value.delivered === 'string', `post ${id} is delivered`)));
    const idsOf = (posted) => {
      assert.ok(posted.every(({ status, value }) => status === 0 && typeof value.id === 'string'), JSON.stringify(posted.map(({ value }) => value)));
      return posted.map(({ value }) => value.id);
    };

    test('two forwarders running at once hand each post over once, and the board shows each delivered', async ({ signal }) => {
      await board.start();
      const resumeFirst = await board.pauseForwarders();
      await startsOnceTheFirstLapses(signal);
      await resumeFirst();
      const ids = idsOf(await Promise.all(Array.from({ length: 8 }, (_, index) => post(`post ${index}`))));
      await eachDelivered(signal, ids);
      assert.deepEqual((await listenToTheEnd(board)).map(({ id }) => id).sort(), [...ids].sort());
    });

    test('a forwarder killed while posts wait for it, and another started, hands every one of them over', async ({ signal }) => {
      await board.start();
      const resume = await board.pauseForwarders();
      const posting = Promise.all(Array.from({ length: 6 }, (_, index) => post(`in flight ${index}`)));
      await resume();
      await board.killForwarders();
      const ids = idsOf(await posting);
      await startsOnceTheFirstLapses(signal);
      await eachDelivered(signal, ids);
      assert.deepEqual((await listenToTheEnd(board)).map(({ id }) => id).sort(), [...ids].sort());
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
