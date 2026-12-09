import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { eventually } from '../local/board-factory.mjs';
import { GRANTS, MEMBERS } from './members.mjs';
import { CASE_MS } from './sessions.mjs';

const { builder, critic, orchestrator } = MEMBERS;
const lead = 'run/lead';

/** The contract table, with the builder also granted to address the lead, whom only the table `lead` defines. */
const TEAM = { members: { ...GRANTS.members, [builder]: { ...GRANTS.members[builder], address: [...GRANTS.members[builder].address, lead] } } };
const LEAD = { members: { [lead]: { address: [builder] } } };
/** The table `lead` as a slip leaves it: an entry with a key no table takes, so the board refuses the whole table. */
const LEAD_REFUSED = JSON.stringify({ members: { [lead]: { address: [builder], write: [builder] } } });

/** A grants table the board refuses, and a grant naming a member no table then defines, concern only the members they name. */
export function grantsFaults(newBoard) {
  describe('a refused grants table and a grant left out concern only their own members', () => {
    let board;
    beforeEach(async () => {
      board = await newBoard();
      await board.grant(TEAM);
      await board.grant(LEAD, 'lead');
      await board.start();
    });
    afterEach(() => board.close());

    test("with the lead's table refused, every other member posts and reads as before, the lead is refused naming its table, the builder's grant to the lead grants nothing, and the forwarder says both", { timeout: CASE_MS }, async (t) => {
      assert.equal((await board.run(['post', '--from', lead, '--to', builder, 'before the slip'])).status, 0);
      await board.writeGrantsText('lead', LEAD_REFUSED);
      const said = await eventually(t.signal, () => board.forwarderLines(), (lines) => lines.some((line) => line.grants !== undefined));
      const { faults } = said.find((line) => line.grants !== undefined).grants;
      assert.deepEqual(faults.map(({ table }) => table).sort(), ['contract.json', 'lead.json']);
      assert.match(faults.find(({ table }) => table === 'lead.json').why, /refused the grants table lead\.json/);
      assert.match(faults.find(({ table }) => table === 'contract.json').why, new RegExp(`address grants of ${builder} in contract\\.json name ${lead}`));

      const toCritic = await board.run(['post', '--from', builder, '--to', critic, 'still here']);
      assert.equal(toCritic.status, 0, JSON.stringify(toCritic.value));
      const heard = await board.run(['listen', '--as', critic, '--timeout', '5000']);
      assert.deepEqual([heard.value.id, heard.value.text], [toCritic.value.id, 'still here']);
      assert.equal((await board.run(['post', '--from', critic, '--to', builder, '--reply-to', toCritic.value.id, 'so am I'])).status, 0);
      assert.deepEqual((await board.run(['posts', '--as', orchestrator, '--from', builder])).value.posts.map(({ text }) => text), ['still here']);

      const fromLead = await board.run(['post', '--from', lead, '--to', builder, 'after the slip']);
      assert.deepEqual([fromLead.status, fromLead.value.refused], [1, 'not-granted']);
      assert.match(fromLead.value.why, /lead\.json/);

      const toLead = await board.run(['post', '--from', builder, '--to', lead, 'to the lead']);
      assert.deepEqual([toLead.status, toLead.value.refused], [1, 'not-granted']);
    });

    test('a member whose grants table is removed is refused as one the grants do not define, while its earlier credential lasts', { timeout: CASE_MS }, async (t) => {
      assert.equal((await board.run(['post', '--from', lead, '--to', builder, 'before the removal'])).status, 0);
      await board.removeGrantsTable('lead');
      await eventually(t.signal, () => board.forwarderLines(), (lines) => lines.some((line) => line.grants?.faults.some(({ why }) => why.includes(`name ${lead}`))));
      const fromLead = await board.run(['post', '--from', lead, '--to', builder, 'after the removal']);
      assert.deepEqual([fromLead.status, fromLead.value.refused], [1, 'not-granted']);
      assert.match(fromLead.value.why, new RegExp(`${lead} is not a member the grants define`));
      assert.equal((await board.run(['post', '--from', builder, '--to', critic, 'still here'])).status, 0);
    });
  });
}
