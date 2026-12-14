import { describe, test, beforeEach, afterEach } from '../watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../../src/ids.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { BoardRefusal } from '../../src/refusal.mjs';
import { SessionId } from '../../src/session-id.mjs';
import { timeText } from '../../src/time-forms.mjs';
import { GRANTS, MEMBERS, freshBoardForEachTest } from './members.mjs';

const critic = MemberId.parse(MEMBERS.critic);
const [session, newerSession] = [SessionId.parse('the-session'), SessionId.parse('a-newer-session')];
const [waiter, newerWaiter] = [BoardId.parse('01JF0000000000000000000000'), BoardId.parse('01JF0000000000000000000001')];
/** Instants the cases' events carry, taken from no clock: the events' own times, and a lease end far ahead of any board's clock. */
const AT_MS = 1_700_000_000_000;
const FAR_AHEAD_MS = 4_102_444_800_000;
/** How many renewals race a turn's end, each pair from a record in a turn. */
const RACES = 25;

const armed = (armedSession = session, armedWaiter = waiter) => ({ kind: 'waiter-armed', session: armedSession, at: AT_MS, waiter: armedWaiter, until: FAR_AHEAD_MS });
/** Arms `armedWaiter` as the member's receiver by recording its arming in place of the one armed, as a receiver does. */
const armedOn = async (port, armedSession = session, armedWaiter = waiter) => port.recordBaseline(critic, { ...armed(armedSession, armedWaiter), replaces: await port.armedReceiver(critic) });
const turnStarted = (round) => ({ kind: 'turn-started', session, at: AT_MS + round, turnLease: FAR_AHEAD_MS - AT_MS });
const refusedNotGranted = (error) => error instanceof BoardRefusal && error.code === 'not-granted';

/** A22 and A23: each writer of a member's record changes only its fields, for its session, and only the member writes it. */
export function a22State(newBoard) {
  describe("A22 each writer changes only its fields of a member's record, and only for its session", () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test("a renewal and a turn's end written at once both land", async () => {
      const port = await board().portOf(MEMBERS.critic);
      await armedOn(port);
      for (let round = 1; round <= RACES; round += 1) {
        await port.recordLayer(critic, turnStarted(round));
        const renewal = { kind: 'renewed', session, at: AT_MS + round, waiter, until: FAR_AHEAD_MS + round };
        const turnEnd = { kind: 'turn-ended', session, at: AT_MS + round };
        await Promise.all([port.recordBaseline(critic, renewal), port.recordLayer(critic, turnEnd)]);
        const written = await port.memberRecord(critic);
        assert.deepEqual([written.until, written.turn, written.turnSince], [timeText(FAR_AHEAD_MS + round), 'out', timeText(AT_MS + round)], `round ${round}`);
      }
    });

    test("an old session's layer event leaves a newer session's record", async () => {
      const port = await board().portOf(MEMBERS.critic);
      await armedOn(port, newerSession, newerWaiter);
      const newers = await port.memberRecord(critic);
      await port.recordLayer(critic, turnStarted(1));
      assert.deepEqual(await port.memberRecord(critic), newers);
      assert.equal((await board().run(['state', MEMBERS.critic])).value.state, 'listening');
    });

    test("a renewal or an end of a receiver a newer arming retired writes nothing, and leaves the armed one's record", async () => {
      const port = await board().portOf(MEMBERS.critic);
      await armedOn(port);
      const newers = await armedOn(port, session, newerWaiter);
      await port.recordBaseline(critic, { kind: 'renewed', session, at: AT_MS + 1, waiter, until: FAR_AHEAD_MS + 1 });
      await port.recordBaseline(critic, { kind: 'waiter-ended', session, at: AT_MS + 2, waiter });
      assert.deepEqual(await port.memberRecord(critic), newers);
    });

    test("the member's record holds its receiver, which stays the armed one once its lease ends, until a newer one arms", async () => {
      const port = await board().portOf(MEMBERS.critic);
      await armedOn(port);
      await port.recordBaseline(critic, { kind: 'waiter-ended', session, at: AT_MS + 1, waiter });
      const ended = await port.memberRecord(critic);
      assert.deepEqual([ended.waiter, ended.until, (await port.armedReceiver(critic))?.toString()], [waiter.toString(), timeText(AT_MS + 1), waiter.toString()]);
      await armedOn(port, newerSession, newerWaiter);
      assert.deepEqual([(await port.memberRecord(critic)).waiter, (await port.armedReceiver(critic))?.toString()], [newerWaiter.toString(), newerWaiter.toString()]);
    });

    test('a receiver arming for a new session takes the record', async () => {
      const port = await board().portOf(MEMBERS.critic);
      await armedOn(port);
      await port.recordLayer(critic, turnStarted(1));
      await armedOn(port, newerSession, newerWaiter);
      assert.deepEqual(await port.memberRecord(critic), { session: newerSession.toString(), waiter: newerWaiter.toString(), until: timeText(FAR_AHEAD_MS), waiterSince: timeText(AT_MS), turn: 'out', baselineChangedAt: timeText(AT_MS) });
    });
  });

  describe("A23 a member's record is the member's alone", () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);
    const withCriticsUser = (user) => ({ members: { ...GRANTS.members, [MEMBERS.critic]: { ...GRANTS.members[MEMBERS.critic], ...user } } });

    test("another member's process writing the record is refused not-granted, and the record stays as it was", async () => {
      await armedOn(await board().portOf(MEMBERS.critic));
      const before = await (await board().portOf(MEMBERS.critic)).memberRecord(critic);
      await board().grant(withCriticsUser({ user: 'root' }));
      const builders = await board().portOf(MEMBERS.builder);
      await assert.rejects(builders.recordBaseline(critic, armed(newerSession, newerWaiter)), refusedNotGranted);
      await assert.rejects(builders.recordLayer(critic, turnStarted(1)), refusedNotGranted);
      await assert.rejects(builders.heartbeat(critic, FAR_AHEAD_MS), refusedNotGranted);
      await board().grant(withCriticsUser({}));
      assert.deepEqual(await (await board().portOf(MEMBERS.critic)).memberRecord(critic), before);
      assert.equal(before.session, session.toString());
    });
  });

  describe('a record that does not parse is read as no record', () => {
    const board = freshBoardForEachTest({ beforeEach, afterEach }, newBoard);

    test("an earlier board's heartbeat where the record is kept reads deaf and not present, and board heartbeat replaces it", async () => {
      await board().placeRecordText(MEMBERS.critic, JSON.stringify({ until: timeText(FAR_AHEAD_MS) }));
      assert.deepEqual((await board().run(['state', MEMBERS.critic])).value, { state: 'deaf' });
      assert.deepEqual((await board().run(['present', MEMBERS.critic])).value, { present: false });
      assert.equal((await board().run(['heartbeat', '--as', MEMBERS.critic])).value.present, true);
      assert.equal((await board().run(['state', MEMBERS.critic])).value.state, 'listening');
    });
  });
}
