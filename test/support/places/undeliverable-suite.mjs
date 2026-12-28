import { describe, test, beforeEach, afterEach } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from '../values/members.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { meaningOfUndeliverable } from '../../../src/outcomes.mjs';
import { newFact } from '../../../src/records.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { msOfTime } from '../../../src/time-forms.mjs';
import { handedAt, handOverUnder } from '../../../src/wake-record.mjs';

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
const [session, another] = ['session-one', 'session-two'].map((id) => SessionId.parse(id));
const process = Object.freeze({ host: 'the-host', pid: 4242, startedAt: 'Tue Dec  1 09:59:00 2026' });
const [first, second] = [msOfTime('2026-12-01T10:00:00.000Z'), msOfTime('2026-12-01T10:00:07.250Z')];
const asId = (text) => BoardId.parse(text);

/**
 * What every real board promises of a message's undeliverable fact at its store: the fact is kept as
 * written and given beside the others, the record's commit boundary takes one per message and none
 * after its read, and the forwarder reads a run's hand-overs at their first moment, another conversation's of the same process among them. When the fact is
 * due is the core's rule and is not proven again here.
 *
 * Each case opens a board of its own, grants it `GRANTS` and starts its forwarder.
 *
 * @param {() => Promise<object>} openBoard as `boardPortSuite` takes it, its board also giving
 *   `recordAsDecided(records, { from, to })`, which records facts about a message between `from` and
 *   `to` as one decision of the board's forwarder, as its own rules record one no member asks for;
 *   `appendUndeliverable(facts, { from, to })`, which appends undeliverable facts about such a message
 *   as the forwarder's pass appends those it decided, at the record's commit boundary; and
 *   `wakeRecordAsTheForwarderReadsIt(member)`, which reads the member's wake record as the forwarder's
 *   pass does, `{ record }` or `{ unreadable }`
 */
export function undeliverableSuite(openBoard) {
  describe("a message's undeliverable fact at the board's store", () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(GRANTS);
      await board.start();
    });
    afterEach(() => board.close());

    const portAs = (member = critic) => board.portAs(member);
    const post = async (text) => ({ id: (await portAs(builder).post({ from: builder, to: critic, text })).id.toString() });
    const read = async (id) => assert.deepEqual(await portAs(critic).markRead(asId(id), critic), { recorded: true });
    const commit = async (port, ids, to, at) => port.commitWake(critic, { session: to, ids, at, follows: await port.lastWake(critic) });

    const undeliverableOf = (id) => newFact({ fact: 'undeliverable', about: asId(id), by: critic, at: '2026-12-01T10:05:00.000Z', state: 'deaf', since: '2026-12-01T10:00:00.000Z' });

    test('an undeliverable fact round-trips with its state and since, and its message\'s facts give it beside the others, with what it means', async () => {
      const { id } = await post('not handed to any session');
      await board.recordAsDecided([undeliverableOf(id)], { from: builder, to: critic });
      const facts = await portAs(critic).facts(critic, asId(id));
      assert.deepEqual([Object.keys(facts).sort(), facts.undeliverable], [['delivered', 'undeliverable'], { at: '2026-12-01T10:05:00.000Z', state: 'deaf', since: '2026-12-01T10:00:00.000Z', means: meaningOfUndeliverable('deaf') }]);
    });

    test('a read recorded after an undeliverable fact is recorded as any read is, and the message\'s facts give both', async () => {
      const { id } = await post('read after all');
      await board.recordAsDecided([undeliverableOf(id)], { from: builder, to: critic });
      await read(id);
      const facts = await portAs(critic).facts(critic, asId(id));
      assert.deepEqual([Object.keys(facts).sort(), facts.undeliverable.state, typeof facts.read], [['delivered', 'read', 'undeliverable'], 'deaf', 'string']);
    });

    test('A24 an undeliverable fact appended again for its message, as by a second pass, leaves the first as it was', async () => {
      const { id } = await post('not handed to any session');
      await board.appendUndeliverable([undeliverableOf(id)], { from: builder, to: critic });
      const later = newFact({ fact: 'undeliverable', about: asId(id), by: critic, at: '2026-12-01T10:09:00.000Z', state: 'offline' });
      await board.appendUndeliverable([later], { from: builder, to: critic });
      const { undeliverable } = await portAs(critic).facts(critic, asId(id));
      assert.deepEqual([undeliverable.at, undeliverable.state, undeliverable.since], ['2026-12-01T10:05:00.000Z', 'deaf', '2026-12-01T10:00:00.000Z']);
    });

    test('A24 an undeliverable fact decided before its message was read and appended after the read is not written, and the read stands alone', async () => {
      const { id } = await post('read between the decision and its append');
      const decided = undeliverableOf(id);
      await read(id);
      await board.appendUndeliverable([decided], { from: builder, to: critic });
      assert.deepEqual(Object.keys(await portAs(critic).facts(critic, asId(id))).sort(), ['delivered', 'read']);
    });

    test("the forwarder reads a run's hand-over of a message at the moment it was first handed, through a release and a hand-over again", async () => {
      const port = portAs();
      const { id } = await post('handed, released and handed again');
      assert.equal(await commit(port, [id], session, first), true);
      await port.releaseHandOver(critic, { session, ids: [asId(id)] });
      assert.equal(await commit(port, [id], session, second), true);
      const seen = await board.wakeRecordAsTheForwarderReadsIt(critic);
      assert.deepEqual([...handedAt(seen.record, session)], [[id, first]]);
    });

    test("the forwarder reads a message's hand-over to another conversation of the serving one's harness process, with its moment", async () => {
      const port = portAs();
      const { id } = await post('handed to the other conversation');
      assert.equal(await port.commitWake(critic, { session: another, ids: [id], at: first, holder: process, follows: await port.lastWake(critic) }), true);
      const { record } = await board.wakeRecordAsTheForwarderReadsIt(critic);
      const handOverTo = (holder) => handOverUnder(record, { id, session, process: holder });
      assert.deepEqual([handOverTo(process), handOverTo({ ...process, pid: 4343 })], [{ since: first, toAnother: true }, undefined]);
    });
  });
}
