import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { BoardId } from '../../src/ids.mjs';
import { MEMBERS, freshBoardForEachTest } from './members.mjs';
import { answerWithoutId } from './show.mjs';
import { systemClock } from '../../src/system-clock.mjs';

const { orchestrator, builder, critic, outsider } = MEMBERS;

/** A13: posts return once delivered, and delivered, read and answered are facts on the board. */
export function a13Delivered(newBoard) {
  describe('A13 delivered, read and answered are facts on the board', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);
    const post = async (...args) => (await board().run(['post', ...args])).value;
    const factsOf = async (id, reader) => (await board().run(['facts', id, '--as', reader])).value;

    test('a post returns its id and thread, and the board shows it delivered', async () => {
      const { status, value } = await board().run(['post', '--from', builder, '--to', critic, 'ready']);
      assert.equal(status, 0);
      assert.deepEqual(Object.keys(value).sort(), ['id', 'thread']);
      assert.equal(value.thread, value.id);
      const facts = await factsOf(value.id, critic);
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
      assert.equal(typeof (await factsOf(value.id, builder)).delivered, 'string');
    });

    test("a reply carries its parent's thread and makes the parent answered", async () => {
      const parent = await post('--from', builder, '--to', critic, 'question');
      const reply = await post('--from', critic, '--to', builder, '--reply-to', parent.id, 'answer');
      const replyToReply = await post('--from', builder, '--to', critic, '--reply-to', reply.id, 'thanks');
      assert.deepEqual([reply.thread, replyToReply.thread], [parent.thread, parent.thread]);
      assert.notEqual(reply.id, parent.id);
      assert.equal(typeof (await factsOf(parent.id, builder)).answered, 'string');
      assert.equal(typeof (await factsOf(reply.id, critic)).answered, 'string');
    });

    test('a reply to a message its sender may not read is refused exactly as one to a message the board does not hold, and answers nothing', async () => {
      const parent = await post('--from', orchestrator, '--to', critic, 'between us');
      const absent = BoardId.fresh(systemClock).toString();
      const toUnreadable = await board().run(['post', '--from', builder, '--to', critic, '--reply-to', parent.id, 'me too']);
      const toAbsent = await board().run(['post', '--from', builder, '--to', critic, '--reply-to', absent, 'me too']);
      assert.deepEqual([toUnreadable.status, toUnreadable.value.refused], [1, 'unknown-parent']);
      assert.deepEqual(answerWithoutId(toUnreadable, parent.id), answerWithoutId(toAbsent, absent));
      assert.equal((await factsOf(parent.id, critic)).answered, undefined);
    });

    test("a recipient's read is recorded once, and a read by anyone else is refused", async () => {
      const { id } = await post('--from', builder, '--to', critic, 'read me');
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id } });
      const { read } = await factsOf(id, critic);
      assert.equal(typeof read, 'string');
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id } });
      assert.equal((await factsOf(id, builder)).read, read);
      const sender = await board().run(['read', id, '--as', builder]);
      assert.deepEqual([sender.status, sender.value.refused], [1, 'not-granted']);
      await readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId(id);
    });

    /** A read by a member that may not read the message answers exactly as a read of an id the board does not hold. */
    const readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId = async (id) => {
      const absent = BoardId.fresh(systemClock).toString();
      const unreadable = await board().run(['read', id, '--as', outsider]);
      const missing = await board().run(['read', absent, '--as', outsider]);
      assert.deepEqual([unreadable.status, unreadable.value.refused], [1, 'unknown-message']);
      assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(missing, absent));
    };

    test('a read of a message the board does not hold is refused as unknown-message', async () => {
      const { status, value } = await board().run(['read', BoardId.fresh(systemClock).toString(), '--as', critic]);
      assert.deepEqual([status, value.refused], [1, 'unknown-message']);
    });

    const { queuesReads } = newBoard.capabilities;

    test('a read by anyone but its recipient, or of a message the board does not hold, is refused while the board can record nothing', { skip: queuesReads === true ? false : queuesReads }, async () => {
      const { id } = await post('--from', builder, '--to', critic, 'read me later');
      await board().stop();
      const sender = await board().run(['read', id, '--as', builder]);
      const unknown = await board().run(['read', BoardId.fresh(systemClock).toString(), '--as', critic]);
      assert.deepEqual([sender.status, sender.value.refused, unknown.status, unknown.value.refused], [1, 'not-granted', 1, 'unknown-message']);
      await readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId(id);
      assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id, queued: 'no-forwarder' } });
    });

    test('a message the board does not hold has no facts', async () => {
      assert.deepEqual(await board().run(['facts', BoardId.fresh(systemClock).toString(), '--as', critic]), { status: 0, value: {} });
    });

    test('the facts of a message its reader may not read are answered exactly as those of a message the board does not hold', async () => {
      const { id } = await post('--from', orchestrator, '--to', critic, 'between us');
      await board().run(['read', id, '--as', critic]);
      const absent = BoardId.fresh(systemClock).toString();
      for (const reader of [builder, outsider]) {
        const unreadable = await board().run(['facts', id, '--as', reader]);
        assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(await board().run(['facts', absent, '--as', reader]), absent), reader);
      }
      assert.deepEqual(Object.keys((await board().run(['facts', id, '--as', orchestrator])).value).sort(), ['delivered', 'read']);
    });
  });
}
