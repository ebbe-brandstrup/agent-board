import { describe, test, beforeEach, afterEach, eventually } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { fileRequest, finishRequest, placeRequest } from '../../../src/forwarder/requests.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';

const [owner, builder, planner] = ['owner', 'run/builder', 'plan/planner'].map((id) => MemberId.parse(id));
const [PROJECT, THREADS, INBOX] = ['agent-board', 'threads', 'inbox'];
/** An owner two agents of different efforts post to, granted nothing but to address them. */
const GRANTS = {
  members: {
    [owner]: { address: ['run/*', `${planner}`] },
    [builder]: { address: [`${owner}`], record: [`${owner}`], project: PROJECT, effort: THREADS, role: 'builder' },
    [planner]: { address: [`${owner}`], record: [`${owner}`], project: PROJECT, effort: INBOX },
  },
};
const BUILDER = { id: 'run/builder', project: PROJECT, effort: THREADS, role: 'builder', state: 'deaf' };
const PLANNER = { id: 'plan/planner', project: PROJECT, effort: INBOX, state: 'deaf' };
const plain = (value) => JSON.parse(JSON.stringify(value));

/**
 * The reads of threads through the port, on every board: that what is published of threads follows
 * what is recorded, is limited, counted and paged by what a listing is asked for, and gives one thread's posts. Which records
 * make a thread what is `threads.test.mjs`'s, how a listing chooses and pages is
 * `thread-listing.test.mjs`'s, and what a reader is shown of one thread is `thread-answers.test.mjs`'s,
 * and none is proven again here.
 *
 * @param {() => Promise<{ portAs: (member: MemberId) => object, grant: (table: object, name?: string) => Promise<void>,
 *   start: () => Promise<void>, close: () => Promise<void> }>} openBoard
 *   opens a fresh board, as the board port suite's `openBoard` does
 */
export function threadReadsSuite(openBoard) {
  describe('reading threads', () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(GRANTS);
    });
    afterEach(() => board.close());

    const post = async (text, { from = builder, to = owner, ...given } = {}) => BoardId.parse(String((await board.portAs(given.recordedBy ?? from).post({ from, to, text, ...given })).id));
    const listing = (asked) => board.portAs(owner).threads(owner, asked).then(plain);
    /** What the owner is given for `asked` once `holds` of it, since a board may publish a change after it answers the one that made it, and a move thread by thread. */
    const listed = (signal, asked, holds, what) => eventually(signal, () => listing(asked), holds, what);
    const idsIn = ({ threads }) => threads.map(({ id }) => id);
    const areExactly = (...ids) => (given) => JSON.stringify(idsIn(given)) === JSON.stringify(ids.map(String));

    test('A39, A43, A46: an owner is listed every thread of its own across efforts, each with who is in it and what is unread, and limits, pages and the total follow a read, a placing, a finish and a post after it', async ({ signal }) => {
      await board.start();
      const ask = await post('which of the two?');
      const answer = await post('the first one', { from: owner, to: builder, recordedBy: builder, thread: ask });
      const plan = await post('a plan to read', { from: planner });
      const aside = await post('the build is green', { filedBy: 'aside' });
      const all = await listed(signal, { open: true }, areExactly(plan, ask), 'both threads are listed');
      assert.deepEqual(all, {
        threads: [
          { id: `${plan}`, project: PROJECT, effort: INBOX, first: `${plan}`, last: `${plan}`, lastFrom: 'plan/planner', unread: 1, finished: false, filings: { agent: 0, default: 0, unfiled: 0, aside: 0 }, kind: 'conversation', participants: [PLANNER] },
          { id: `${ask}`, project: PROJECT, effort: THREADS, first: `${ask}`, last: `${answer}`, lastFrom: 'owner', unread: 1, finished: false, filings: { agent: 0, default: 0, unfiled: 0, aside: 0 }, kind: 'conversation', participants: [BUILDER] },
        ],
        total: { threads: 2, unread: 2 },
      });
      assert.deepEqual(idsIn(await listed(signal, { kinds: ['aside'] }, areExactly(aside), 'the aside is listed when asked for')), [`${aside}`]);

      const first = await listing({ limit: 1 });
      assert.deepEqual([idsIn(first), first.total], [[`${plan}`], undefined]);
      const second = await listing({ limit: 1, after: first.next });
      assert.deepEqual([idsIn(second), second.next], [[`${ask}`], undefined]);

      await board.portAs(owner).markRead(plan, owner);
      await listed(signal, { open: true, limit: 0 }, ({ total }) => total.unread === 1, 'the read is counted');
      await board.portAs(owner).recordInTheLog(owner, { about: plan, request: placeRequest({ effort: THREADS }) });
      await listed(signal, { open: true, effort: THREADS }, areExactly(plan, ask), 'the placed thread is listed under its new effort');
      assert.deepEqual([await listing({ open: true, limit: 0, effort: INBOX }), idsIn(await listing({ effort: INBOX }))], [{ threads: [], total: { threads: 0, unread: 0 } }, []]);
      await board.portAs(owner).recordInTheLog(owner, { about: plan, request: finishRequest() });
      const open = await listed(signal, { open: true }, areExactly(ask), 'the finished thread is not listed among the open');
      assert.deepEqual([open.total, idsIn(await listing({}))], [{ threads: 1, unread: 1 }, [plan, ask].map(String)]);
      const after = await post('one more thing', { from: planner, thread: plan });
      const { threads: [reopened] } = await listed(signal, { open: true }, areExactly(plan, ask), 'a post into the finished thread opens it');
      assert.deepEqual([reopened.last, reopened.effort, reopened.finished], [`${after}`, THREADS, false]);
    });

    test("A38: a thread's posts are given in order with their facts, and a post moved to another is given there and not where it was, the thread it left empty being listed no more", async ({ signal }) => {
      await board.start();
      const [ask, other] = [await post('a question'), await post('another')];
      const inIt = async (id) => (await board.portAs(owner).thread(owner, id)).map(({ id: each, text, facts }) => [String(each), text, Object.keys(facts).sort()]);
      assert.deepEqual(await inIt(ask), [[`${ask}`, 'a question', ['delivered']]]);
      await board.portAs(builder).recordInTheLog(builder, { about: other, request: fileRequest({ thread: ask }) });
      assert.deepEqual(await inIt(ask), [[`${ask}`, 'a question', ['delivered']], [`${other}`, 'another', ['delivered', 'filed']]]);
      const given = await listed(signal, { open: true }, (page) => areExactly(ask)(page) && page.threads[0].last === `${other}`, 'the move is listed in both threads');
      assert.deepEqual(given.total, { threads: 1, unread: 1 });
      for (const [reader, id] of [[owner, other], [planner, ask]]) await assert.rejects(board.portAs(reader).thread(reader, id), (error) => error instanceof BoardRefusal && error.code === 'unknown-thread');
    });
  });
}
