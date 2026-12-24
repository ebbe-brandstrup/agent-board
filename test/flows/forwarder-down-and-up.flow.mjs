import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { orchestrator, builder, critic } = MEMBERS;
/** The pass markers' sender and recipient, whose messages the cases do not look at. */
const MARKER = { from: orchestrator, to: builder };

const boards = flowBoards();

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`the forwarder down and up, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());

    test('A13 a post and a read made while no forwarder can run are answered queued, and are delivered and recorded once one runs', async () => {
      board = await openBoard();
      await board.grant(GRANTS);
      const posted = await board.run(['post', '--from', builder, '--to', critic, 'while the forwarder is down']);
      assert.deepEqual([posted.status, posted.value.queued, typeof posted.value.id], [0, 'no-forwarder', 'string'], JSON.stringify(posted.value));
      await board.start();
      const heard = await board.run(['listen', '--as', critic]);
      assert.deepEqual([heard.value.id, heard.value.text], [posted.value.id, 'while the forwarder is down']);
      await board.stop();
      const read = await board.run(['read', posted.value.id, '--as', critic]);
      assert.deepEqual([read.status, read.value.read, read.value.queued], [0, posted.value.id, 'no-forwarder'], JSON.stringify(read.value));
      await board.start();
      await board.afterAPass(MARKER);
      const facts = await board.run(['facts', posted.value.id, '--as', critic]);
      assert.deepEqual(Object.keys(facts.value).sort(), ['delivered', 'read']);
    });
  });
}

describe('the forwarder down and up, on the local board, where a command may start one', () => {
  let board;
  afterEach(() => board?.close());

  test('A13 a post on a board with no forwarder running is delivered by the forwarder the post starts, and the message is handed over', async () => {
    board = await boards.local();
    await board.grant(GRANTS);
    await board.allowForwarders();
    const posted = await board.run(['post', '--from', builder, '--to', critic, 'nothing runs yet']);
    assert.deepEqual([posted.status, Object.keys(posted.value).sort()], [0, ['id', 'thread']], JSON.stringify(posted.value));
    const heard = await board.run(['listen', '--as', critic]);
    assert.equal(heard.value.id, posted.value.id);
  });
});
