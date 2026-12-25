import { describe, test, afterEach, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { commandPath } from '../support/places/commands.mjs';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { runProcess } from '../support/places/run-board.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
/** The board's bound on a message out of reach, short so the case sees it pass. */
const BOUND_MS = 1500;
/** A heartbeat's time to live that outlasts the case, so its member listens throughout. */
const LISTENS_THROUGHOUT_MS = 3_600_000;

const boards = flowBoards();

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`could not deliver, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());

    test('A24 a message to a member whose receiver ended gets one undeliverable after the bound, and a later read is recorded as well', async ({ signal }) => {
      board = await openBoard({ leases: { undeliverable: BOUND_MS } });
      await board.grant(GRANTS);
      await board.start();
      const receiver = runProcess(process.execPath, [commandPath('board-receive'), '--as', critic, '--harness', 'pi', '--session', 'a-pi-session', '--session-start', 'startup'], { env: board.envOf(critic), stdin: '' });
      const posted = (await board.run(['post', '--from', builder, '--to', critic, 'handed to a session that ended'])).value;
      assert.equal((await receiver).status, 0);

      const factsOf = async () => (await board.run(['facts', posted.id, '--as', builder])).value;
      const { undeliverable } = await eventually(signal, factsOf, (facts) => 'undeliverable' in facts, 'the message gets its undeliverable fact once the bound has passed');
      assert.deepEqual([undeliverable.state, typeof undeliverable.since, undeliverable.means.includes(undeliverable.state)], ['deaf', 'string', true]);

      assert.deepEqual(await board.run(['read', posted.id, '--as', critic]), { status: 0, value: { read: posted.id } });
      const after = await factsOf();
      const { means, ...carried } = undeliverable;
      assert.deepEqual([Object.keys(after).sort(), after.undeliverable], [['delivered', 'read', 'undeliverable'], carried]);
    });

    test('a message to a member dropped from the grants while it listens gets its undeliverable fact after the bound, as no session of it can be handed it', async ({ signal }) => {
      board = await openBoard({ leases: { undeliverable: BOUND_MS } });
      const { [critic]: criticsGrant, ...others } = GRANTS.members;
      await board.grant({ members: others });
      await board.grant({ members: { [critic]: criticsGrant } }, 'critic');
      await board.start();
      assert.equal((await board.run(['heartbeat', '--as', critic, '--ttl', String(LISTENS_THROUGHOUT_MS)])).value.present, true);
      const posted = (await board.run(['post', '--from', builder, '--to', critic, 'to a member about to be dropped'])).value;

      await board.removeGrantsTable('critic');
      const { undeliverable } = await eventually(signal, async () => (await board.run(['facts', posted.id, '--as', builder])).value, (facts) => 'undeliverable' in facts, 'the message gets its undeliverable fact once the bound has passed');
      assert.equal(undeliverable.state, 'listening');
    });
  });
}
