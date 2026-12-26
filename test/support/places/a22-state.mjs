import { describe, test, beforeEach, afterEach, eventually } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from '../values/members.mjs';
import { processIdentity } from '../../../src/harness-process.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { meaningOfState } from '../../../src/records.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { timeText } from '../../../src/time-forms.mjs';

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
const [session, newerSession] = [SessionId.parse('the-session'), SessionId.parse('a-newer-session')];
const [waiter, newerWaiter] = [BoardId.parse('01JF0000000000000000000000'), BoardId.parse('01JF0000000000000000000001')];
/** Instants the cases' events carry, taken from no clock: the events' own times, and a lease end far ahead of any board's clock. */
const AT_MS = 1_700_000_000_000;
const FAR_AHEAD_MS = 4_102_444_800_000;
/** A presence lease that outlasts any case, and one that has lapsed by the time it is asked of. */
const LONG_TTL_MS = 3_600_000;
const LAPSED_TTL_MS = 1;
/** How many renewals race a turn's end, each pair from a record in a turn. */
const RACES = 25;

const armed = (armedSession = session, armedWaiter = waiter, harness = undefined) => ({ kind: 'waiter-armed', session: armedSession, at: AT_MS, waiter: armedWaiter, until: FAR_AHEAD_MS, harness });
/** Arms `armedWaiter` as the member's receiver by recording its arming in place of the one armed, as a receiver does. */
const armedOn = async (port, armedSession = session, armedWaiter = waiter, harness = undefined) => port.recordBaseline(critic, { ...armed(armedSession, armedWaiter, harness), replaces: await port.armedReceiver(critic) });
const turnStarted = (round, turnSession = session) => ({ kind: 'turn-started', session: turnSession, at: AT_MS + round, turnLease: FAR_AHEAD_MS - AT_MS });
const refusedNotGranted = (error) => error instanceof BoardRefusal && error.code === 'not-granted';

/**
 * The member's record through the port, on every board: A7, a member is present while its state is
 * working or listening, which a heartbeat alone keeps listening; A22, each writer of the record
 * changes only its fields, for its session; and A23, only the member writes it. The rules that
 * decide each change are the record's own (`member-events.mjs`) and its reading's
 * (`member-state.mjs`), and are not proven again here: these cases show each board's store keeps
 * what those rules decide, under writes made at once, and reads it back to every member.
 *
 * Each case opens a board of its own, grants it `GRANTS` and starts its forwarder.
 *
 * @param {() => Promise<{ portAs: (member: MemberId) => object, grant: (table: object, name?: string) => Promise<void>,
 *   start: () => Promise<void>, placeRecordText: (member: string, text: string) => Promise<void>,
 *   recordOf: (member: MemberId) => Promise<object | undefined>, close: () => Promise<void> }>} openBoard
 *   opens a fresh board, as `boardPortSuite` takes it, which also places a text where the board keeps
 *   a member's record (`placeRecordText`) and reads the record as its forwarder does (`recordOf`)
 */
export function a22State(openBoard) {
  let board;
  beforeEach(async () => {
    board = await openBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());
  /** A member's state as the board answers it, with what it means. */
  const said = (state, since) => ({ state, ...(since === undefined ? {} : { since }), means: meaningOfState(state) });
  const stateTo = (reader = builder) => board.portAs(reader).memberState(critic);
  const presentTo = async (reader = builder) => (await board.portAs(reader).present(critic)).present;

  describe('A7 a member is present while it is working or listening', () => {
    test('present follows the state: working and listening are present, and a harness gone is offline whatever the leases say', async () => {
      const port = board.portAs(critic);
      const harness = await processIdentity(process.pid);
      await armedOn(port, session, waiter, harness);
      assert.deepEqual([await presentTo(), await stateTo()], [true, said('listening', timeText(AT_MS))]);
      await port.recordLayer(critic, turnStarted(1));
      assert.deepEqual([await presentTo(), await stateTo()], [true, said('working', timeText(AT_MS + 1))]);
      const newerArming = armed(newerSession, newerWaiter).at;
      await armedOn(port, newerSession, newerWaiter, { ...harness, startedAt: `${harness.startedAt}-another-start` });
      assert.deepEqual([await presentTo(), await stateTo()], [false, said('offline', timeText(newerArming))], 'offline since the arming that found the harness gone');
    });

    test('a heartbeat alone keeps a member listening, never offline, and deaf once it lapses', async ({ signal }) => {
      await board.portAs(critic).heartbeat(critic, LONG_TTL_MS);
      const listening = await stateTo();
      assert.deepEqual([listening.state, typeof listening.since], ['listening', 'string']);
      await board.portAs(critic).heartbeat(critic, LAPSED_TTL_MS);
      const deaf = await eventually(signal, () => stateTo(), ({ state }) => state !== 'listening', 'the lease lapses');
      assert.equal(deaf.state, 'deaf');
    });

    test('a member with no record reads deaf, with no since, and not present', async () => {
      assert.deepEqual([await stateTo(), await presentTo()], [said('deaf'), false]);
    });
  });

  describe("A22 each writer changes only its fields of a member's record, and only for its session", () => {
    test("a renewal and a turn's end written at once both land", async () => {
      const port = board.portAs(critic);
      await armedOn(port);
      for (let round = 1; round <= RACES; round += 1) {
        await port.recordLayer(critic, turnStarted(round));
        const renewal = { kind: 'renewed', session, at: AT_MS + round, waiter, until: FAR_AHEAD_MS + round };
        const turnEnd = { kind: 'turn-ended', session, at: AT_MS + round };
        await Promise.all([port.recordBaseline(critic, renewal), port.recordLayer(critic, turnEnd)]);
        const written = await board.recordOf(critic);
        assert.deepEqual([written.until, written.turn, written.turnSince], [timeText(FAR_AHEAD_MS + round), 'out', timeText(AT_MS + round)], `round ${round}`);
      }
    });

    test("a turn is the harness process's that claimed it: one left claimed by an earlier process is over once another arms the session, and one the arming process claims stays", async () => {
      const port = board.portAs(critic);
      const taking = await processIdentity(process.pid);
      const earlier = { ...taking, startedAt: `${taking.startedAt}-an-earlier-start` };
      await armedOn(port, session, waiter, earlier);
      await port.recordLayer(critic, { ...turnStarted(1), harness: earlier });
      await armedOn(port, session, newerWaiter, taking);
      assert.equal((await stateTo()).state, 'listening');
      await port.recordLayer(critic, { ...turnStarted(2), harness: taking });
      assert.deepEqual([(await stateTo()).state, (await board.recordOf(critic)).turnHarness], ['working', taking]);
    });

    test("an old session's layer event leaves a newer session's record", async () => {
      const port = board.portAs(critic);
      await armedOn(port, newerSession, newerWaiter);
      const newers = await board.recordOf(critic);
      await port.recordLayer(critic, turnStarted(1));
      assert.deepEqual(await board.recordOf(critic), newers);
      assert.equal((await stateTo()).state, 'listening');
    });

    test("a renewal or an end of a receiver a newer arming retired writes nothing, and leaves the armed one's record", async () => {
      const port = board.portAs(critic);
      await armedOn(port);
      const newers = await armedOn(port, session, newerWaiter);
      await port.recordBaseline(critic, { kind: 'renewed', session, at: AT_MS + 1, waiter, until: FAR_AHEAD_MS + 1 });
      await port.recordBaseline(critic, { kind: 'waiter-ended', session, at: AT_MS + 2, waiter });
      assert.deepEqual(await board.recordOf(critic), newers);
    });

    test("the member's record holds its receiver, which stays the armed one once its lease ends, until a newer one arms", async () => {
      const port = board.portAs(critic);
      await armedOn(port);
      await port.recordBaseline(critic, { kind: 'waiter-ended', session, at: AT_MS + 1, waiter });
      const ended = await board.recordOf(critic);
      assert.deepEqual([ended.waiter, ended.until, ended.waiterEnded, (await port.armedReceiver(critic))?.toString()], [waiter.toString(), undefined, timeText(AT_MS + 1), waiter.toString()]);
      await armedOn(port, newerSession, newerWaiter);
      assert.deepEqual([(await board.recordOf(critic)).waiter, (await port.armedReceiver(critic))?.toString()], [newerWaiter.toString(), newerWaiter.toString()]);
    });

    test('a receiver arming for a new session takes the record', async () => {
      const port = board.portAs(critic);
      await armedOn(port);
      await port.recordLayer(critic, turnStarted(1));
      await armedOn(port, newerSession, newerWaiter);
      assert.deepEqual(await board.recordOf(critic), { session: newerSession.toString(), waiter: newerWaiter.toString(), until: timeText(FAR_AHEAD_MS), waiterSince: timeText(AT_MS), renewedAt: timeText(AT_MS), turn: 'out' });
    });
  });

  describe("A23 a member's record is the member's alone", () => {
    const withCriticsUser = (user) => ({ members: { ...GRANTS.members, [MEMBERS.critic]: { ...GRANTS.members[MEMBERS.critic], ...user } } });

    test("another member's process writing the record is refused not-granted, and the record stays as it was", async () => {
      await armedOn(board.portAs(critic));
      const before = await board.recordOf(critic);
      await board.grant(withCriticsUser({ user: 'root' }));
      const builders = board.portAs(builder);
      await assert.rejects(builders.recordBaseline(critic, armed(newerSession, newerWaiter)), refusedNotGranted);
      await assert.rejects(builders.recordLayer(critic, turnStarted(1)), refusedNotGranted);
      await assert.rejects(builders.heartbeat(critic, FAR_AHEAD_MS), refusedNotGranted);
      await board.grant(withCriticsUser({}));
      assert.deepEqual(await board.recordOf(critic), before);
      assert.equal(before.session, session.toString());
    });
  });

  describe('a record that does not parse is read as no record', () => {
    test("an earlier board's heartbeat where the record is kept reads deaf and not present, and a heartbeat replaces it", async () => {
      await board.placeRecordText(MEMBERS.critic, JSON.stringify({ until: timeText(FAR_AHEAD_MS) }));
      assert.deepEqual([await stateTo(), await presentTo()], [said('deaf'), false]);
      assert.equal((await board.portAs(critic).heartbeat(critic, LONG_TTL_MS)).present, true);
      assert.equal((await stateTo()).state, 'listening');
    });
  });
}
