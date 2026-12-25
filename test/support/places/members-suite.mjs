import { describe, test, beforeEach, afterEach, eventually } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MemberId } from '../../../src/member-id.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';

const [owner, agent, later, outside] = ['owner', 'run/agent', 'run/team/later', 'elsewhere'].map((id) => MemberId.parse(id));
const [PROJECT, EFFORT, MOVED_TO] = ['agent-board', 'threads', 'inbox'];
/** An owner who may address whoever is under `run`, one agent there, and a member outside it. */
const OWNER = { members: { [owner]: { address: ['run/*'] }, [outside]: { project: PROJECT } } };
const agentsTable = (effort, more = {}) => ({ members: { [agent]: { address: [`${owner}`], project: PROJECT, effort, role: 'builder', files: { at: '/in/agent', seen: '/seen/agent' } }, ...more } });
const listedAgent = (effort) => ({ id: 'run/agent', project: PROJECT, effort, role: 'builder', files: { at: '/in/agent', seen: '/seen/agent' }, state: 'deaf' });

const isNotGranted = (error) => error instanceof BoardRefusal && error.code === 'not-granted';
const plain = (value) => JSON.parse(JSON.stringify(value));

/**
 * Whom a member may address, through the port, on every board: that the list has their fields and
 * states, and that it and what the member may post follow the grants tables with no credential issued
 * again. What a table's entries grant is `grants.test.mjs`'s and `member-list.test.mjs`'s, and is not
 * proven again here.
 *
 * @param {() => Promise<{ portAs: (member: MemberId) => object, grant: (table: object, name?: string) => Promise<void>,
 *   writeTable: (name: string, table: object) => Promise<void>, start: () => Promise<void>, close: () => Promise<void> }>} openBoard
 *   opens a fresh board, as the board port suite's `openBoard` does; `writeTable` changes a grants table and nothing else
 */
export function membersSuite(openBoard) {
  describe('whom a member may address', () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(OWNER, 'owner');
      await board.grant(agentsTable(EFFORT), 'agents');
      await board.start();
    });
    afterEach(() => board.close());

    /** The list `reader` is given once `holds` of it, a board whose forwarder has published none yet being asked again. */
    const listed = (signal, reader, holds, what) => eventually(signal, () => board.portAs(reader).members(reader).then(plain, (error) => {
      if (isNotGranted(error)) return [];
      throw error;
    }), holds, what);

    test('A36, A45: a member granted a prefix lists whoever is under it with their fields and state, and posts to one defined under it after its credential was issued, and to none outside it, while an earlier post keeps the effort it was sent under', async ({ signal }) => {
      assert.deepEqual(await listed(signal, owner, (list) => list.length === 1, 'the agent is listed'), [listedAgent(EFFORT)]);
      const before = await board.portAs(owner).post({ from: owner, to: agent, text: 'under the first effort' });

      await board.writeTable('agents', agentsTable(MOVED_TO, { [later]: {} }));
      assert.deepEqual(await listed(signal, owner, (list) => list.length === 2, 'the later member is listed'), [listedAgent(MOVED_TO), { id: 'run/team/later', state: 'deaf' }]);
      const toLater = await board.portAs(owner).post({ from: owner, to: later, text: 'welcome' });
      const since = await board.portAs(owner).post({ from: owner, to: agent, text: 'under the second effort' });
      const shown = await board.portAs(owner).posts(owner, owner);
      assert.deepEqual(shown.map(({ id, effort }) => [String(id), effort]), [[String(before.id), EFFORT], [String(toLater.id), undefined], [String(since.id), MOVED_TO]]);
      await assert.rejects(board.portAs(owner).post({ from: owner, to: outside, text: 'not under run' }), isNotGranted);
    });
  });
}
