import { describe, test, beforeEach, afterEach } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { fileRequest, finishRequest, placeRequest, reopenRequest } from '../../../src/forwarder/requests.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { systemClock } from '../../../src/system-clock.mjs';
import { EMPTY_TURN_RECORD, textKey, withDeclared, withPrompt } from '../../../src/turn-record.mjs';

const [owner, agent, stranger, reader] = ['owner', 'run/agent', 'run/stranger', 'run/reader'].map((id) => MemberId.parse(id));
/** An agent that records what its owner says to it, one that does not, and a reader that posts nothing. */
const THREAD_GRANTS = {
  members: {
    [owner]: { address: [`${agent}`, `${stranger}`] },
    [agent]: { address: [`${owner}`], record: [`${owner}`], project: 'agent-board', effort: 'threads', files: { at: '/shared/agent', seen: '/inbox' } },
    [stranger]: { address: [`${owner}`], read: [`${agent}`] },
    [reader]: { read: [`${owner}`, `${agent}`, `${stranger}`] },
  },
};
const session = SessionId.parse('session-one');
/** How long a look that is expected to end with none waits. */
const NONE_WITHIN_MS = 300;

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/**
 * Threads through the port, on every board: that a post keeps everything it was given, that a post's
 * log of facts that can happen again is stored and read in order, and one refusal of each kind the
 * port reports of them. Which member may do what is `forwarder-threads.test.mjs`'s and is not proven
 * again here.
 *
 * Each case opens a board of its own, grants it `THREAD_GRANTS` and starts its forwarder.
 *
 * @param {() => Promise<{ portAs: (member: MemberId) => object, grant: (table: object, name?: string) => Promise<void>,
 *   start: () => Promise<void>, close: () => Promise<void> }>} openBoard opens a fresh board, as the
 *   board port suite's `openBoard` does
 */
export function threadsSuite(openBoard) {
  describe('threads on the board', () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(THREAD_GRANTS);
      await board.start();
    });
    afterEach(() => board.close());

    const post = (text, given = {}) => board.portAs(given.recordedBy ?? given.from ?? agent).post({ from: agent, to: owner, text, ...given }).then(({ id, thread }) => ({ id: BoardId.parse(String(id)), thread: String(thread) }));
    const logged = (member, about, request) => board.portAs(member).recordInTheLog(member, { about, request });
    const RECORDED = { recorded: true };

    test('a post its recipient recorded, into a thread and with fields and attachments of its own, is read back with all it was given and what its recorder was granted for, and is delivered and read, so it is handed over to no receiver and no listen', async () => {
      const head = await post('which of the two?');
      const fields = { status: 'approved', question: { source: 'tracker', id: '7' } };
      const id = BoardId.fresh(systemClock);
      const attachments = [`/inbox/${id}/plan.md`];
      const said = await post('the first one', { id, from: owner, to: agent, recordedBy: agent, thread: head.id, fields, attachments, filedBy: 'agent' });
      assert.equal(said.thread, head.id.toString());
      const { at, ...shown } = await board.portAs(agent).show(agent, said.id);
      assert.equal(typeof at, 'string');
      assert.deepEqual(JSON.parse(JSON.stringify(shown)), {
        kind: 'post', id: said.id.toString(), from: 'owner', to: 'run/agent', text: 'the first one', verifiedBy: 'recorded', recordedBy: 'run/agent',
        thread: head.id.toString(), project: 'agent-board', effort: 'threads', fields, attachments, filedBy: 'agent',
      });
      assert.deepEqual(Object.keys(await board.portAs(agent).facts(agent, said.id)).sort(), ['delivered', 'read']);
      assert.equal(await board.portAs(agent).nextUnread(agent, { session, timeout: NONE_WITHIN_MS }), undefined);
      const typed = await post('and then?', { from: owner, to: agent });
      const { message, ack } = await board.portAs(agent).take(agent, { timeout: 0 });
      await ack();
      assert.deepEqual([String(message.id), await board.portAs(agent).take(agent, { timeout: NONE_WITHIN_MS })], [`${typed.id}`, undefined]);
    });

    test('a prompt and a declaration written to a turn record at once are both kept, and the record is empty before any', async () => {
      assert.deepEqual(await board.portAs(agent).turn(agent), EMPTY_TURN_RECORD);
      const [prompt, declared] = ['a prompt', 'a declared text'].map((text) => ({ id: BoardId.fresh(systemClock).toString(), text }));
      const written = await Promise.all([
        board.portAs(agent).changeTurn(agent, async (record) => withPrompt(record, { ...prompt, turn: 't1' })),
        board.portAs(agent).changeTurn(agent, (record) => withDeclared(record, declared)),
      ]);
      const held = await board.portAs(agent).turn(agent);
      assert.deepEqual(held, { ...EMPTY_TURN_RECORD, prompts: [{ id: prompt.id, turn: 't1', text: textKey(prompt.text) }], declared: [declared] });
      assert.ok(written.some((record) => isDeepStrictEqual(record, held)), 'the later change answers the record as it wrote it');
    });

    test('a post moved twice, the second time back to where it was, is in the thread it was moved to last, and every move stays on the board in the order made', async () => {
      const [head, other] = [await post('one thread'), await post('another thread')];
      const moved = await post('moved about', { thread: head.id });
      assert.deepEqual(await logged(agent, moved.id, fileRequest({ thread: other.id })), RECORDED);
      assert.deepEqual(await logged(agent, moved.id, fileRequest({ thread: head.id })), RECORDED);
      assert.equal(String((await board.portAs(owner).facts(owner, moved.id)).filed.thread), head.id.toString());
      const { records } = await board.portAs(reader).records(reader, {});
      const moves = records.filter((record) => record.fact === 'filed' && record.about.equals(moved.id));
      const once = new Map(moves.map(({ number, thread }) => [number, thread.toString()]));
      assert.deepEqual([...once], [[1, other.id.toString()], [2, head.id.toString()]]);
    });

    test("a member says which effort a thread belongs to, and that it is finished and not finished, though it sent and received none but a later post of the thread's", async () => {
      const head = await post('the first post');
      await post('a later post, to another', { from: owner, to: stranger, thread: head.id });
      for (const request of [placeRequest({ effort: 'elsewhere' }), finishRequest(), reopenRequest()]) assert.deepEqual(await logged(stranger, head.id, request), RECORDED, request.kind);
    });

    test('a post into a thread the board does not hold, a move by a member that may read the post and not move it, and a word on a thread the member has no post in are refused, and record nothing', async () => {
      const head = await post('the thread');
      const absent = BoardId.fresh(systemClock);
      await assert.rejects(post('into no thread', { thread: absent }), refusedAs('unknown-thread'));
      await assert.rejects(logged(stranger, head.id, fileRequest({ thread: head.id })), refusedAs('not-granted'));
      await assert.rejects(logged(stranger, head.id, finishRequest()), refusedAs('unknown-thread'));
      assert.deepEqual([(await board.portAs(agent).posts(agent, agent)).length, Object.keys(await board.portAs(agent).facts(agent, head.id))], [1, ['delivered']]);
    });
  });
}
