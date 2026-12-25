import { describe, test, afterEach, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { orchestrator: lead, builder: agent, critic: sender } = MEMBERS;

/** `GRANTS`, with the lead also reading its agent's inbox. */
const TEAM = { members: { ...GRANTS.members, [lead]: { ...GRANTS.members[lead], inbox: [agent] } } };
/** `TEAM`, with the agent retired to the lead. */
const AGENT_RETIRED = { members: { ...TEAM.members, [agent]: { ...TEAM.members[agent], retiredTo: lead } } };

const boards = flowBoards();

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`a retired member, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());

    test('A61 a coordinator sees what its agent has not read, retires it, and the sender learns whom to write to instead', async ({ signal }) => {
      board = await openBoard();
      await board.grant(TEAM);
      await board.start();
      const inbox = async (...only) => {
        const { status, value } = await board.run(['inbox', '--as', lead, '--of', agent, ...only]);
        assert.equal(status, 0, JSON.stringify(value));
        return value.inbox.map(({ id, text, facts }) => [id, text, Object.keys(facts).sort()]);
      };
      const { id } = (await board.run(['post', '--from', sender, '--to', agent, 'for the agent'])).value;
      assert.deepEqual(await inbox('--unread'), [[id, 'for the agent', ['delivered']]]);

      await board.writeGrantsText('members', JSON.stringify(AGENT_RETIRED));
      const { returned } = await eventually(signal, async () => (await board.run(['facts', id, '--as', sender])).value, (facts) => 'returned' in facts, 'the message is returned to its sender');
      assert.equal(returned.successor, lead);

      const refused = await board.run(['post', '--from', sender, '--to', agent, 'one more']);
      assert.deepEqual([refused.status, refused.value.refused, refused.value.why?.includes(lead)], [1, 'retired', true], refused.value.why);
      for (const asked of [['state', agent], ['present', agent], ['heartbeat', '--as', agent]]) {
        assert.equal((await board.run(asked)).value.retiredTo, lead, `board ${asked[0]} names the successor`);
      }
      assert.deepEqual(await inbox('--unread'), []);
      assert.deepEqual(await inbox(), [[id, 'for the agent', ['delivered', 'returned']]]);
    });
  });
}
