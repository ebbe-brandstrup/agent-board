import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { orchestrator, builder, critic } = MEMBERS;
/**
 * A forwarder lease short enough to lapse while a case's forwarder is stopped, and long enough for a
 * forwarder a command starts to claim the board on a loaded machine: a starter gives the forwarder it
 * starts one lease to claim, and ends it, answering its post queued, where it has not.
 */
const SHORT_FORWARDER_LEASE_MS = 5000;
const POSTS = 6;
const MARKER = { from: orchestrator, to: builder };
const NONE_WITHIN_MS = 300;

const boards = flowBoards();

/** Posts `POSTS` messages from the builder to the critic at once, and resolves to their ids. */
async function postsMade(board, when) {
  const posted = await Promise.all(Array.from({ length: POSTS }, (_, index) => board.run(['post', '--from', builder, '--to', critic, `${when} ${index}`])));
  assert.ok(posted.every(({ status, value }) => status === 0 && typeof value.id === 'string'), JSON.stringify(posted.map(({ value }) => value)));
  return posted.map(({ value }) => value.id);
}

/** The ids of as many messages as `posted` holds, as the critic's listens are handed them, in order of id; one handed over twice is there twice. */
async function heardOnce(board, posted) {
  const heard = [];
  for (const _ of posted) heard.push((await board.run(['listen', '--as', critic])).value.id);
  return heard.toSorted();
}

/**
 * How another forwarder takes over once a stopped one's lease lapses: on the local board a waiting
 * post's own command starts it; on a NATS board, which starts no forwarder of its own, the
 * installation's supervisor starts it, as the case does here.
 */
const TAKING_OVER = {
  local: async () => {},
  NATS: (board) => board.start(),
};

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`forwarder failover, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());

    test('A13 a forwarder that stops while posts wait for it is taken over from once its lease lapses, the posts handed over by its successor, and each post, those made once it comes back among them, handed over once', async () => {
      board = await openBoard({ leases: { forwarder: SHORT_FORWARDER_LEASE_MS } });
      await board.grant(GRANTS);
      await board.start();
      const resumeFirst = await board.pauseForwarders();
      const posted = await postsMade(board, 'waiting');
      await TAKING_OVER[kind](board);
      assert.deepEqual(await heardOnce(board, posted), posted.toSorted());
      await resumeFirst();
      const postedWhileBothLive = await postsMade(board, 'once it comes back');
      assert.deepEqual(await heardOnce(board, postedWhileBothLive), postedWhileBothLive.toSorted());
      await board.afterAPass(MARKER);
      assert.deepEqual((await board.run(['listen', '--as', critic, '--timeout', String(NONE_WITHIN_MS)])).value, { none: true });
    });
  });
}
