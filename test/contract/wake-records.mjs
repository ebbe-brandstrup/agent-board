import { describe, test, beforeEach, afterEach, eventually } from '../watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './members.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { SessionId } from '../../src/session-id.mjs';
import { msOfTime } from '../../src/time-forms.mjs';

const critic = MemberId.parse(MEMBERS.critic);
const [session, otherSession] = [SessionId.parse('session-one'), SessionId.parse('session-two')];
const [first, second] = [msOfTime('2026-12-01T10:00:00.000Z'), msOfTime('2026-12-01T10:00:07.250Z')];

/**
 * A member's unread messages and wake record, through the port, as every board keeps them.
 *
 * @param {() => Promise<object>} newBoard the adapter's board factory
 * @param {(board: object, member: string) => Promise<{ port: object, close: () => Promise<void> }>} openPort
 *   opens a port that acts as `member`
 */
export function wakeRecordContract(newBoard, openPort) {
  describe("a member's unread messages and wake record, through the port", () => {
    let board;
    const opened = [];
    beforeEach(async () => {
      board = await newBoard();
      await board.grant(GRANTS);
      await board.start();
    });
    afterEach(async () => {
      for (const { close } of opened.splice(0)) await close();
      await board.close();
    });
    const portAs = async (member = MEMBERS.critic) => {
      const one = await openPort(board, member);
      opened.push(one);
      return one.port;
    };
    const post = async (text) => (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value;
    const read = (id) => board.run(['read', id, '--as', MEMBERS.critic]);
    const readHeld = async (t, id) => {
      await read(id);
      await eventually(t.signal, async () => (await board.run(['facts', id, '--as', MEMBERS.critic])).value, ({ read: at }) => at !== undefined);
    };
    const nextId = async (port, options) => (await port.nextUnread(critic, { session, timeout: 300, ...options }))?.id.toString();
    const commit = async (port, ids, to = session, at = first) => port.commitWake(critic, { session: to, ids, at, follows: await port.lastWake(critic) });

    test('the next unread is the oldest post to the member that is not read, and it stays next until it is', async () => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two')];
      assert.deepEqual([await nextId(port), await nextId(port)], [one.id, one.id]);
      await read(one.id);
      const message = await port.nextUnread(critic, { session, timeout: 2000 });
      assert.deepEqual([message.id.toString(), message.from.toString(), message.thread.toString(), message.text], [two.id, MEMBERS.builder, two.thread, 'two']);
    });

    test('a look passes over the messages it is told to, as a receiver gathering a wake does, writing nothing', async () => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two')];
      assert.equal(await nextId(port, { except: [one.id] }), two.id);
      assert.equal(await nextId(port, { except: [one.id, two.id] }), undefined);
      assert.equal(await nextId(port), one.id);
    });

    test("a committed wake's messages are left out for that session's run alone, and the wake is the member's last", async () => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two')];
      assert.equal(await port.lastWake(critic), undefined);
      assert.equal(await commit(port, [one.id]), true);
      assert.deepEqual([await nextId(port), await nextId(port, { session: otherSession })], [two.id, one.id]);
      assert.equal(await commit(port, [two.id], session, second), true);
      assert.equal(await nextId(port), undefined);
      assert.equal(await (await portAs()).lastWake(critic), second);
    });

    test("the unread count of a session's run is how many posts the next unread would give it, one after another", async (t) => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two'), await post('three')];
      assert.equal(await port.unreadCount(critic, session), 3);
      await commit(port, [one.id]);
      assert.deepEqual([await port.unreadCount(critic, session), await port.unreadCount(critic, otherSession)], [2, 3]);
      await readHeld(t, two.id);
      assert.deepEqual([await port.unreadCount(critic, session), await port.unreadCount(critic, otherSession)], [1, 2]);
    });

    test('a wake holding a message already handed to the run is refused whole, recording nothing, and of wakes committed at once with the same message exactly one is', async () => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two')];
      await commit(port, [one.id]);
      assert.equal(await commit(port, [two.id, one.id], session, second), false);
      assert.deepEqual([await nextId(port), await port.lastWake(critic)], [two.id, first]);
      assert.equal(await commit(port, [one.id], otherSession), true);
      const racing = SessionId.parse('racing');
      const ports = await Promise.all(Array.from({ length: 6 }, () => portAs()));
      const answers = await Promise.all(ports.map((each) => commit(each, [two.id], racing)));
      assert.deepEqual(answers.filter(Boolean), [true]);
    });

    test("a wake, with messages or without, that follows a last wake no longer the member's, as when another receiver woke the session meanwhile, is refused, recording nothing", async () => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two')];
      await commit(port, [one.id]);
      assert.equal(await port.commitWake(critic, { session, ids: [two.id], at: second, follows: undefined }), false);
      assert.deepEqual([await nextId(port), await port.lastWake(critic)], [two.id, first]);
      assert.equal(await port.commitWake(critic, { session, ids: [], at: second, follows: undefined }), false);
      assert.equal(await port.lastWake(critic), first);
      assert.equal(await port.commitWake(critic, { session, ids: [], at: second, follows: first }), true);
      assert.equal(await port.commitWake(critic, { session, ids: [two.id], at: second + 1, follows: second }), true);
      assert.deepEqual([await nextId(port), await port.lastWake(critic)], [undefined, second + 1]);
    });

    test("receivers changing a member's wake record at once, before any wake of it, each change it, one after another", async () => {
      const ports = await Promise.all(Array.from({ length: 6 }, () => portAs()));
      const sessions = ports.map((_, index) => SessionId.parse(`started-${index}`));
      await Promise.all(ports.map((each, index) => each.startRun(critic, sessions[index])));
      assert.equal(await ports[0].lastWake(critic), undefined);
    });

    test('a wake handing nothing over, as a renewal, is the last wake, and leaves what the run was handed', async () => {
      const port = await portAs();
      const one = await post('one');
      await commit(port, [one.id]);
      assert.deepEqual([await commit(port, [], session, second), await commit(port, [], session, second + 1)], [true, true]);
      assert.deepEqual([await port.lastWake(critic), await nextId(port)], [second + 1, undefined]);
    });

    test("a new run of a session is handed nothing yet, so it is given again what it never read, and the member's other sessions keep what theirs were handed", async () => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two')];
      for (const to of [session, otherSession]) await commit(port, [one.id], to);
      await commit(port, [two.id]);
      await port.startRun(critic, session);
      assert.equal(await nextId(port), one.id);
      assert.equal(await commit(port, [one.id]), true);
      assert.deepEqual([await nextId(port), await nextId(port, { session: otherSession })], [two.id, two.id]);
      assert.equal(await port.lastWake(critic), first);
    });

    test("a hand-over released from a run is given to it again, and the member's last wake, the run's other hand-overs and other sessions' runs stay", async () => {
      const port = await portAs();
      const [one, two] = [await post('one'), await post('two')];
      await commit(port, [one.id], otherSession);
      await commit(port, [one.id, two.id], session, second);
      await port.releaseHandOver(critic, { session, ids: [one.id] });
      assert.deepEqual([await nextId(port), await nextId(port, { except: [one.id] }), await nextId(port, { session: otherSession })], [one.id, undefined, two.id]);
      assert.equal(await port.lastWake(critic), second);
    });

    test("a run's hand-over of a message goes once the board holds its read, so the record keeps only what is handed and unread", async (t) => {
      const port = await portAs();
      const one = await post('one');
      await commit(port, [one.id]);
      await readHeld(t, one.id);
      assert.equal(await commit(port, [one.id], session, second), true);
    });
  });
}
