import { describe, test, beforeEach, afterEach, eventually } from '../watchdog.mjs';
import assert from 'node:assert/strict';
import { MEMBERS, freshBoardForEachTest } from './members.mjs';
import { msOfTime, timeText } from '../../src/time-forms.mjs';
import { processIdentity } from '../../src/harness-process.mjs';
import { BoardId } from '../../src/ids.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { SessionId } from '../../src/session-id.mjs';

const { builder, critic } = MEMBERS;
/** A time to live that outlasts any case, and one that has lapsed by the time it is asked of. */
const LONG_TTL_MS = 3_600_000;
const LAPSED_TTL_MS = 1;
const presentOf = async (board) => (await board().run(['present', critic])).value.present;
const stateOf = async (board) => (await board().run(['state', critic])).value;
/** Instants the records carry, taken from no clock: the events' own times, and a lease end far ahead of any board's clock. */
const AT_MS = 1_700_000_000_000;
const FAR_AHEAD_MS = 4_102_444_800_000;
const waiter = BoardId.parse('01JF0000000000000000000000');
const armedFor = (session, harness) => ({ kind: 'waiter-armed', session: SessionId.parse(session), at: AT_MS, waiter, until: FAR_AHEAD_MS, harness });

/** A7: a member is present while its state is working or listening, which a heartbeat alone keeps listening. */
export function a7Presence(newBoard) {
  describe('A7 a member is present while it is working or listening', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test('a heartbeat makes its member present until its time to live lapses', async ({ signal }) => {
      const beat = await board().run(['heartbeat', '--as', critic, '--ttl', String(LONG_TTL_MS)]);
      assert.equal(beat.status, 0);
      assert.equal(beat.value.present, true);
      assert.ok(!Number.isNaN(msOfTime(beat.value.until)), beat.value.until);
      assert.deepEqual((await board().run(['present', critic])).value, { present: true });
      await board().run(['heartbeat', '--as', critic, '--ttl', String(LAPSED_TTL_MS)]);
      await eventually(signal, () => presentOf(board), (present) => present === false, 'the member is no longer present');
      assert.deepEqual(await board().run(['present', critic]), { status: 0, value: { present: false } });
    });

    test('present follows the state: working and listening are present, and a harness gone is offline whatever the leases say', async () => {
      const port = await board().portOf(critic);
      const member = MemberId.parse(critic);
      const harness = await processIdentity(process.pid);
      await port.armReceiver(member, waiter);
      await port.recordBaseline(member, armedFor('the-session', harness));
      assert.deepEqual([await presentOf(board), await stateOf(board)], [true, { state: 'listening', since: timeText(AT_MS) }]);
      await port.recordLayer(member, { kind: 'turn-started', session: SessionId.parse('the-session'), at: AT_MS + 1, turnLease: FAR_AHEAD_MS - AT_MS });
      assert.deepEqual([await presentOf(board), await stateOf(board)], [true, { state: 'working', since: timeText(AT_MS + 1) }]);
      await port.recordBaseline(member, armedFor('a-newer-session', { ...harness, startedAt: `${harness.startedAt}-another-start` }));
      assert.deepEqual([await presentOf(board), await stateOf(board)], [false, { state: 'offline' }]);
    });

    test('board heartbeat alone keeps a member listening and never offline', async ({ signal }) => {
      await board().run(['heartbeat', '--as', critic, '--ttl', String(LONG_TTL_MS)]);
      const listening = await stateOf(board);
      assert.deepEqual([listening.state, typeof listening.since], ['listening', 'string']);
      await board().run(['heartbeat', '--as', critic, '--ttl', String(LAPSED_TTL_MS)]);
      const deaf = await eventually(signal, () => stateOf(board), ({ state }) => state !== 'listening', 'the lease lapses');
      assert.equal(deaf.state, 'deaf');
    });

    test('a board with no records reads deaf, with no since, and not present', async () => {
      assert.deepEqual(await board().run(['state', critic]), { status: 0, value: { state: 'deaf' } });
      assert.equal(await presentOf(board), false);
    });

    test('once presence lapses, a post to the member is delivered and waits for it', async ({ signal }) => {
      await board().run(['heartbeat', '--as', critic, '--ttl', String(LAPSED_TTL_MS)]);
      await eventually(signal, () => presentOf(board), (present) => present === false, 'the member is no longer present');
      const plain = await board().run(['post', '--from', builder, '--to', critic, 'for later']);
      assert.equal(plain.status, 0);
      const heard = await board().run(['listen', '--as', critic, '--timeout', '2000']);
      assert.deepEqual([heard.value.id, heard.value.text], [plain.value.id, 'for later']);
    });
  });
}
