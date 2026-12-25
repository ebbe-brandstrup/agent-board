import { describe, test, beforeEach, afterEach, eventually } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from '../values/members.mjs';
import { afterAWholePass } from './pass-marker.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { newFact } from '../../../src/records.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { msOfTime } from '../../../src/time-forms.mjs';
import { handedAt } from '../../../src/wake-record.mjs';

const [orchestrator, builder, critic, studioCritic] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic, MEMBERS.studioCritic].map((id) => MemberId.parse(id));
const session = SessionId.parse('session-one');
const [first, second] = [msOfTime('2026-12-01T10:00:00.000Z'), msOfTime('2026-12-01T10:00:07.250Z')];
const AT = '2026-12-01T10:05:00.000Z';

/** `GRANTS`, with the critic retired to the orchestrator. */
const CRITIC_RETIRED = { members: { ...GRANTS.members, [critic]: { ...GRANTS.members[critic], retiredTo: orchestrator.toString() } } };

/**
 * What every real board promises of the messages a forwarder returns: a pass over a retired member
 * writes the fact its commit boundary allows, and the message is from then on unread nowhere the port
 * says what is, while it is still there to be read. Which retirements a run looks at, and which outcome
 * of a message wins, are the cores' rules and are not proven again here.
 *
 * Each case opens a board of its own, grants it `GRANTS` and starts its forwarder.
 *
 * @param {() => Promise<object>} openBoard as `undeliverableSuite` takes it, its board also giving
 *   `appendReturned(facts, { from, to })`, which appends returned facts about messages between `from`
 *   and `to` as the forwarder's pass appends those it decided, at the record's commit boundary, and
 *   resolves once every member is shown them
 */
export function returnedSuite(openBoard) {
  describe("a retired member's messages, returned", () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(GRANTS);
      await board.start();
    });
    afterEach(() => board.close());

    const portAs = (member = critic) => board.portAs(member);
    const post = async (text, to = critic) => BoardId.parse(String((await portAs(builder).post({ from: builder, to, text })).id));
    const read = async (id) => assert.deepEqual(await portAs().markRead(id, critic), { recorded: true });
    const factsOf = (id) => portAs(builder).facts(builder, id);
    const kindsOf = async (id) => Object.keys(await factsOf(id)).sort();
    const isReturned = (signal, id) => eventually(signal, () => kindsOf(id), (kinds) => kinds.includes('returned'), `the message ${id} is returned`);
    const returnedOf = (id) => newFact({ fact: 'returned', about: id, by: critic, at: AT, successor: orchestrator });
    const returnNow = (...ids) => board.appendReturned(ids.map(returnedOf), { from: builder, to: critic });
    const afterAPass = () => afterAWholePass(async () => {
      const marker = await portAs(builder).post({ from: builder, to: orchestrator, text: 'a pass marker' });
      return { delivered: marker.queued === undefined, id: marker.id.toString(), answer: marker };
    });

    test('A53 a pass returns what a retired member had not read, an undeliverable message among them, and leaves a read one', async ({ signal }) => {
      const [unread, undelivered, wasRead, toAnother] = [await post('unread'), await post('undeliverable'), await post('read'), await post('to a member not retired', studioCritic)];
      await read(wasRead);
      await board.appendUndeliverable([newFact({ fact: 'undeliverable', about: undelivered, by: critic, at: AT, state: 'offline' })], { from: builder, to: critic });
      await board.grant(CRITIC_RETIRED);
      for (const id of [unread, undelivered]) await isReturned(signal, id);
      const all = async () => Promise.all([unread, undelivered, wasRead, toAnother].map(factsOf));
      const facts = await all();
      assert.deepEqual(facts.map((held) => [Object.keys(held).sort(), held.returned?.successor?.toString()]), [
        [['delivered', 'returned'], orchestrator.toString()],
        [['delivered', 'returned', 'undeliverable'], orchestrator.toString()],
        [['delivered', 'read'], undefined],
        [['delivered'], undefined],
      ]);
      assert.equal(await portAs(studioCritic).unreadCount(studioCritic, session), 1);
      await afterAPass();
      assert.deepEqual(await all(), facts, 'a further pass writes nothing more of them');
    });

    test('A52 a return decided before its message was read and appended after the read is not written', async () => {
      const id = await post('read between the decision and its append');
      await read(id);
      await returnNow(id);
      assert.deepEqual(await kindsOf(id), ['delivered', 'read']);
    });

    test('A52 a read recorded after a return stands beside it', async () => {
      const id = await post('read by a session it was handed to before');
      await returnNow(id);
      await read(id);
      assert.deepEqual(await kindsOf(id), ['delivered', 'read', 'returned']);
    });

    test('A54 a returned message is not waiting or handed over, while a later one is once the member is no longer retired', async ({ signal }) => {
      const returned = [await post('one'), await post('two'), await post('three')];
      await board.grant(CRITIC_RETIRED);
      for (const id of returned) await isReturned(signal, id);
      await board.grant(GRANTS);
      await afterAPass();
      const later = await post('posted once the retirement was undone');
      assert.equal(await portAs().unreadCount(critic, session), 1);
      assert.equal(String((await portAs().nextUnread(critic, { session })).id), String(later));
    });

    test('a message is listened to once, whether it was returned or not', async () => {
      const [returned, next] = [await post('returned'), await post('not returned')];
      await returnNow(returned);
      const given = [];
      for (let listen = 0; listen < 2; listen += 1) {
        const { message, ack } = await portAs().take(critic, {});
        given.push([String(message.id), message.text]);
        await ack();
      }
      assert.deepEqual(given, [[String(returned), 'returned'], [String(next), 'not returned']]);
    });

    test('A54 a wake record drops a returned message', async () => {
      const [returned, kept] = [await post('returned'), await post('still unread')];
      const wake = async (ids, at) => assert.equal(await portAs().commitWake(critic, { session, ids, at, follows: await portAs().lastWake(critic) }), true);
      const handed = async () => [...handedAt((await board.wakeRecordAsTheForwarderReadsIt(critic)).record, session).keys()];
      await wake([returned, kept].map(String), first);
      await returnNow(returned);
      assert.deepEqual(await handed(), [returned, kept].map(String), 'the record is as its last change left it');
      await wake([], second);
      assert.deepEqual(await handed(), [String(kept)]);
    });

    test("A54 a returned message is shown whole to its sender's reader and to its recipient", async () => {
      const id = await post('the whole text');
      await returnNow(id);
      for (const reader of [orchestrator, critic]) {
        const [shown, facts] = [await portAs(reader).show(reader, id), await portAs(reader).facts(reader, id)];
        assert.deepEqual([shown.text, String(shown.from), String(shown.to), String(facts.returned.successor)], ['the whole text', 'run/builder', 'run/critic', 'run/orchestrator'], `to ${reader}`);
      }
    });

    test('A54 a listing of threads counts a returned message as not unread', async ({ signal }) => {
      const listed = (unread) => eventually(signal, () => portAs().threads(critic, { open: true }), ({ threads, total }) => threads.length === 2 && total.unread === unread, `${unread} of the threads are listed unread`);
      const [returned, kept] = [await post('returned'), await post('still unread')];
      await listed(2);
      await returnNow(returned);
      const { threads } = await listed(1);
      assert.deepEqual(threads.map(({ id, unread }) => [String(id), unread]), [[String(kept), 1], [String(returned), 0]]);
    });
  });
}
