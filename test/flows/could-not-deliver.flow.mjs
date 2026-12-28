import { describe, test, afterEach, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { commandPath } from '../support/places/commands.mjs';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { runProcess } from '../support/places/run-board.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
/** A bound on a message out of reach that does not pass while the case runs. */
const OUTLASTS_THE_CASE_MS = 3_600_000;
/** A bound that has passed by the time a forwarder started after the receiver ended makes its first pass. */
const PASSED_MS = 1;

const boards = flowBoards();

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`could not deliver, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());

    test('A24 a message to a member whose receiver ended gets one undeliverable once the bound has passed, and a later read is recorded as well', async ({ signal }) => {
      board = await openBoard({ leases: { undeliverable: OUTLASTS_THE_CASE_MS } });
      await board.grant(GRANTS);
      await board.start();
      const posted = (await board.run(['post', '--from', builder, '--to', critic, 'handed to a session that ended'])).value;
      const receiver = await runProcess(process.execPath, [commandPath('board-receive'), '--as', critic, '--harness', 'pi', '--session', 'a-pi-session', '--session-start', 'startup'], { env: board.envOf(critic), stdin: '' });
      assert.equal(receiver.status, 0);

      const factsOf = async () => (await board.run(['facts', posted.id, '--as', builder])).value;
      assert.deepEqual(Object.keys(await factsOf()), ['delivered']);
      await board.stop();
      await board.setLeases({ undeliverable: PASSED_MS });
      await board.start();
      const { undeliverable } = await eventually(signal, factsOf, (facts) => 'undeliverable' in facts, 'the message gets its undeliverable fact once the bound has passed');
      assert.deepEqual([undeliverable.state, typeof undeliverable.since, undeliverable.means.includes(undeliverable.state)], ['deaf', 'string', true]);

      assert.deepEqual(await board.run(['read', posted.id, '--as', critic]), { status: 0, value: { read: posted.id } });
      assert.deepEqual(Object.keys(await factsOf()).sort(), ['delivered', 'read', 'undeliverable']);
    });
  });
}
