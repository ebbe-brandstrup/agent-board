import { describe, test, afterEach, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
const lead = 'run/lead';

/** The members' grants, with the builder also granted to address the lead, whom only the table `lead` defines. */
const TEAM = { members: { ...GRANTS.members, [builder]: { ...GRANTS.members[builder], address: [...GRANTS.members[builder].address, lead] } } };
const LEAD = { members: { [lead]: { address: [builder] } } };
/** The table `lead` as a slip leaves it: an entry with a key no table takes, so the board refuses the whole table. */
const LEAD_REFUSED = JSON.stringify({ members: { [lead]: { address: [builder], write: [builder] } } });

const boards = flowBoards();

/** The grants tables the forwarder last said leave something out, once it has said `holds` of them. */
async function faultyTablesOnceSaid(signal, board, holds, what) {
  const said = await eventually(signal, () => board.forwarderLines(), (lines) => {
    const last = lines.findLast((line) => line.grants !== undefined);
    return last !== undefined && holds(last.grants.faults.map(({ table }) => table).sort());
  }, what);
  return said.findLast((line) => line.grants !== undefined).grants.faults.map(({ table }) => table).sort();
}

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`a grants change, on the ${kind} board`, () => {
    let board;
    afterEach(() => board?.close());

    test("a member lists whom it may post to, and a grants table refused, then removed, while the forwarder runs refuses posts from and to the member it defines, naming the table while it is refused, and the forwarder says which tables it leaves out, while the other members post and listen as before", async ({ signal }) => {
      board = await openBoard();
      await board.grant(TEAM);
      await board.grant(LEAD, 'lead');
      await board.start();
      assert.equal((await board.run(['post', '--from', lead, '--to', builder, 'before the slip'])).status, 0);
      const { members, means } = (await board.run(['members', '--as', builder])).value;
      assert.deepEqual([members.map(({ id }) => id).includes(lead), members.every(({ state }) => typeof means[state] === 'string')], [true, true], JSON.stringify(members));

      await board.writeGrantsText('lead', LEAD_REFUSED);
      const refused = await faultyTablesOnceSaid(signal, board, (tables) => tables.includes('lead.json'), "the forwarder says it refused the lead's table");
      assert.deepEqual(refused, ['lead.json', 'members.json']);
      const fromLead = await board.run(['post', '--from', lead, '--to', builder, 'after the slip']);
      assert.deepEqual([fromLead.status, fromLead.value.refused], [1, 'not-granted']);
      assert.match(fromLead.value.why, /lead\.json/);
      assert.deepEqual((await board.run(['post', '--from', builder, '--to', lead, 'to the lead'])).value.refused, 'not-granted');
      const toCritic = await board.run(['post', '--from', builder, '--to', critic, 'still here']);
      assert.equal(toCritic.status, 0, JSON.stringify(toCritic.value));
      assert.equal((await board.run(['listen', '--as', critic])).value.id, toCritic.value.id);

      await board.removeGrantsTable('lead');
      await faultyTablesOnceSaid(signal, board, (tables) => !tables.includes('lead.json'), "the forwarder says the lead's table is gone");
      const removed = await board.run(['post', '--from', lead, '--to', builder, 'after the removal']);
      assert.deepEqual([removed.status, removed.value.refused, removed.value.why.includes(lead), removed.value.why.includes('lead.json')], [1, 'not-granted', true, false], removed.value.why);
      assert.equal((await board.run(['post', '--from', builder, '--to', critic, 'still here after the removal'])).status, 0);
    });
  });
}
