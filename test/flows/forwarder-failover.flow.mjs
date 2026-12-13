import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { orchestrator, builder, critic } = MEMBERS;
/** A forwarder lease short enough to lapse while a case's forwarder is stopped. */
const SHORT_FORWARDER_LEASE_MS = 1000;
const POSTS = 6;
const MARKER = { from: orchestrator, to: builder };
const NONE_WITHIN_MS = 300;

const boards = flowBoards();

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

    test('A13 a forwarder that stops while posts wait for it is taken over from once its lease lapses, the posts handed over by its successor, and none handed over again once it comes back', async () => {
      board = await openBoard({ leases: { forwarder: SHORT_FORWARDER_LEASE_MS } });
      await board.grant(GRANTS);
      await board.start();
      const resumeFirst = await board.pauseForwarders();
      const posted = await Promise.all(Array.from({ length: POSTS }, (_, index) => board.run(['post', '--from', builder, '--to', critic, `post ${index}`])));
      assert.ok(posted.every(({ status, value }) => status === 0 && typeof value.id === 'string'), JSON.stringify(posted.map(({ value }) => value)));
      await TAKING_OVER[kind](board);
      const heard = [];
      for (const _ of posted) heard.push((await board.run(['listen', '--as', critic])).value.id);
      assert.deepEqual(heard.sort(), posted.map(({ value }) => value.id).sort());
      await resumeFirst();
      await board.afterAPass(MARKER);
      assert.deepEqual((await board.run(['listen', '--as', critic, '--timeout', String(NONE_WITHIN_MS)])).value, { none: true });
    });
  });
}
