import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { BoardId } from '../../src/ids.mjs';
import { MEMBERS, freshBoardForEachTest } from './members.mjs';

const { builder, critic } = MEMBERS;

/** A13: posts return once delivered, and delivered, read and answered are facts on the board. */
export function a13Delivered(newBoard) {
  describe('A13 delivered, read and answered are facts on the board', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (...args) => (await board().run(['post', ...args])).value;
    const factsOf = async (id) => (await board().run(['facts', id])).value;

    test('a post returns its id and thread, and the board shows it delivered', async () => {
      const { status, value } = await board().run(['post', '--from', builder, '--to', critic, 'ready']);
      assert.equal(status, 0);
      assert.deepEqual(Object.keys(value).sort(), ['id', 'thread']);
      assert.equal(value.thread, value.id);
      const facts = await factsOf(value.id);
      assert.deepEqual(Object.keys(facts), ['delivered']);
      assert.ok(!Number.isNaN(Date.parse(facts.delivered)));
    });

    test('a post does not return while the board holds its delivery back, and returns its id and thread once delivered', async () => {
      const release = await board().holdDelivery();
      let settled = false;
      const posting = board().run(['post', '--from', builder, '--to', critic, 'held']).finally(() => { settled = true; });
      await sleep(700);
      const settledWhileHeld = settled;
      await release();
      const { status, value } = await posting;
      assert.equal(settledWhileHeld, false);
      assert.equal(status, 0);
      assert.deepEqual(Object.keys(value).sort(), ['id', 'thread']);
      assert.equal(typeof (await factsOf(value.id)).delivered, 'string');
    });

    test("a reply carries its parent's thread and makes the parent answered", async () => {
      const parent = await post('--from', builder, '--to', critic, 'question');
      const reply = await post('--from', critic, '--to', builder, '--reply-to', parent.id, 'answer');
      const replyToReply = await post('--from', builder, '--to', critic, '--reply-to', reply.id, 'thanks');
      assert.deepEqual([reply.thread, replyToReply.thread], [parent.thread, parent.thread]);
      assert.notEqual(reply.id, parent.id);
      assert.equal(typeof (await factsOf(parent.id)).answered, 'string');
      assert.equal(typeof (await factsOf(reply.id)).answered, 'string');
    });

    test("a recipient's read is recorded once, and a read by anyone else is refused", async () => {
      const { id } = await post('--from', builder, '--to', critic, 'read me');
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id } });
      const { read } = await factsOf(id);
      assert.equal(typeof read, 'string');
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id } });
      assert.equal((await factsOf(id)).read, read);
      const stranger = await board().run(['read', id, '--as', builder]);
      assert.deepEqual([stranger.status, stranger.value.refused], [1, 'not-granted']);
    });

    test('a read of a message the board does not hold is refused as unknown-message', async () => {
      const { status, value } = await board().run(['read', BoardId.fresh().toString(), '--as', critic]);
      assert.deepEqual([status, value.refused], [1, 'unknown-message']);
    });

    test('a read by anyone but its recipient, or of a message the board does not hold, is refused while the board can record nothing', async () => {
      const { id } = await post('--from', builder, '--to', critic, 'read me later');
      await board().stop();
      const stranger = await board().run(['read', id, '--as', builder]);
      const unknown = await board().run(['read', BoardId.fresh().toString(), '--as', critic]);
      assert.deepEqual([stranger.status, stranger.value.refused, unknown.status, unknown.value.refused], [1, 'not-granted', 1, 'unknown-message']);
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id, queued: true } });
    });

    test('a message the board does not hold has no facts', async () => {
      assert.deepEqual(await board().run(['facts', BoardId.fresh().toString()]), { status: 0, value: {} });
    });
  });
}
