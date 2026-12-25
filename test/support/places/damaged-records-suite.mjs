import { describe, test, beforeEach, afterEach, eventually, settles } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from '../values/members.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { BoardRefusal, isOfOneMessage } from '../../../src/refusal.mjs';
import { SessionId } from '../../../src/session-id.mjs';
import { systemClock } from '../../../src/system-clock.mjs';

const [orchestrator, builder, critic, studioCritic, recorder] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic, MEMBERS.studioCritic, RECORDER].map((id) => MemberId.parse(id));
const session = SessionId.parse('session-one');

/** Text a board's damage holds where it holds any, which no refusal or answer may show. */
export const STORED_TEXT = 'SECRET words';

/**
 * What every real board promises of a message its record holds and cannot be read: it concerns only
 * the members that may read the message and the requests that name it.
 *
 * Each case opens a board of its own, holding a message of the builder's to the critic for each
 * damage there is, between two whole ones.
 *
 * @param {(options?: { leases?: object }) => Promise<object>} openBoard as `boardPortSuite` takes it,
 *   under the board factory's `options` where given, its board also giving
 *   `placeDamaged(damages, { from, to })`, which leaves the board holding a message for each of
 *   `damages`, its post damaged so where the board keeps it, and resolves to their ids in order; `damageFact(id, fact, { from, to })`,
 *   which leaves the board holding that fact of a message as text that is no record
 * @param {string[]} damages the names of the damages this board's record can hold a post in
 */
export function damagedRecordsSuite(openBoard, damages) {
  describe('a message the board holds and cannot read', () => {
    let board;
    let between;
    const ports = new Map();
    const portOf = (member) => {
      if (!ports.has(member)) ports.set(member, board.portAs(member));
      return ports.get(member);
    };
    beforeEach(async () => {
      ports.clear();
      board = await openBoard();
      await board.grant(GRANTS);
      await board.grant(RECORDER_GRANTS, 'recorder');
      await board.start();
      const first = await posted('first');
      const damaged = await board.placeDamaged(damages, { from: builder, to: critic });
      between = { first, damaged, last: await posted('last') };
    });
    afterEach(async () => {
      await board?.close();
    });

    const posted = async (text, from = builder, to = critic) => asId((await board.portAs(from).post({ from, to, text })).id);
    const standIn = (id) => ({ id: id.toString(), unreadable: true });
    /** Each item given, as its id and its text, or that it stands for a message that cannot be read, having checked that what it says names the message and shows nothing stored. */
    const given = (items) => items.map((item) => {
      if (item.unreadable === undefined) return { id: item.id.toString(), text: item.text };
      assert.match(item.unreadable, new RegExp(`${item.id} and cannot read`));
      assert.ok(!JSON.stringify(item).includes(STORED_TEXT));
      assert.deepEqual(Object.keys(item).sort(), ['id', 'unreadable']);
      return standIn(item.id);
    });
    const wholeHistory = () => [{ id: between.first.toString(), text: 'first' }, ...between.damaged.map(standIn), { id: between.last.toString(), text: 'last' }];

    test('a member that listens is handed each message in order, one that cannot be read told by its id in its place, and goes on past it once acknowledged', async ({ signal }) => {
      const handed = [];
      for (const _ of wholeHistory()) {
        const taken = await settles(signal, portOf(critic).take(critic), 'the next message is taken');
        handed.push(taken.message);
        await taken.ack();
      }
      assert.deepEqual(given(handed), wholeHistory());
    });

    test('a session is handed each unread message in order, one that cannot be read told by its id in its place, until it is marked read as any other', async ({ signal }) => {
      const handed = [];
      const next = () => settles(signal, portOf(critic).nextUnread(critic, { session, except: handed.map(({ id }) => id.toString()) }), 'the next unread message is given');
      for (const _ of wholeHistory()) handed.push(await next());
      assert.deepEqual(given(handed), wholeHistory());
      assert.equal(await portOf(critic).unreadCount(critic, session), wholeHistory().length);
      for (const id of [between.first, ...between.damaged]) assert.deepEqual(await portOf(critic).markRead(id, critic), { recorded: true });
      assert.deepEqual(given([await settles(signal, portOf(critic).nextUnread(critic, { session }), 'the message still unread is given')]), [{ id: between.last.toString(), text: 'last' }]);
    });

    test("a sender's posts, a recipient's inbox and a recorder's records give every message, one that cannot be read by its id in its place", async () => {
      assert.deepEqual(given(await portOf(critic).posts(critic, builder)), wholeHistory());
      for (const unread of [false, true]) assert.deepEqual(given(await portOf(critic).inbox(critic, critic, { unread })), wholeHistory());
      const items = new Map();
      for (let after, read; read === undefined || read.records.length > 0; after = read.position) {
        read = await portOf(recorder).records(recorder, { after });
        for (const item of read.records) if (item.kind !== 'fact') items.set(item.id.toString(), item);
      }
      assert.deepEqual(given([...items.values()]), wholeHistory());
    });

    test('a member that may read the message is refused bad-record for it, naming it and showing nothing stored, as it shows it, replies to it or posts it again, and is told its facts', async ({ signal }) => {
      for (const [index, id] of between.damaged.entries()) {
        const asks = {
          show: () => portOf(critic).show(critic, id),
          reply: () => portOf(critic).post({ from: critic, to: builder, text: 'a reply', replyTo: id }),
          'the same post again': () => portOf(builder).post({ from: builder, to: critic, text: 'again', id }),
        };
        for (const [what, ask] of Object.entries(asks)) {
          const refusal = await settles(signal, ask().then((answer) => assert.fail(`answered ${JSON.stringify(answer)}`), (error) => error), `${what} of ${damages[index]} is answered`);
          assert.ok(refusal instanceof BoardRefusal, refusal.stack);
          assert.deepEqual([refusal.code, isOfOneMessage(refusal)], ['bad-record', true], `${what} of ${damages[index]}: ${refusal.message}`);
          assert.ok(refusal.message.includes(id.toString()) && !refusal.message.includes(STORED_TEXT), refusal.message);
        }
        assert.equal(typeof (await portOf(critic).facts(critic, id)).delivered, 'string', damages[index]);
      }
    });

    test('what a member is told of a message it may not read is the same whether it is whole, damaged or absent', async () => {
      const told = async (id) => {
        const answers = [];
        for (const ask of [
          () => portOf(studioCritic).show(studioCritic, id),
          () => portOf(studioCritic).facts(studioCritic, id),
          () => portOf(studioCritic).markRead(id, studioCritic),
          () => portOf(studioCritic).post({ from: studioCritic, to: builder, text: 'a reply', replyTo: id }),
        ]) answers.push(await ask().then((answer) => ({ answer }), ({ code, message }) => ({ code, message })));
        return JSON.stringify(answers).replaceAll(id.toString(), '<id>');
      };
      const ofAbsent = await told(BoardId.fresh(systemClock));
      assert.match(ofAbsent, /unknown-message.*unknown-parent/);
      for (const id of [between.first, ...between.damaged]) assert.equal(await told(id), ofAbsent);
      const underItsId = (id) => portOf(studioCritic).post({ from: studioCritic, to: builder, text: 'mine', id }).then(() => 'taken', ({ code, message }) => `${code} ${message}`.replaceAll(id.toString(), '<id>'));
      const ofWhole = await underItsId(between.first);
      assert.match(ofWhole, /^id-reused/);
      for (const id of between.damaged) assert.equal(await underItsId(id), ofWhole);
    });

    test("a fact that cannot be read refuses only its message's facts, naming the message, and counts as held", async ({ signal }) => {
      await board.damageFact(between.first, 'read', { from: builder, to: critic });
      const refusal = await portOf(builder).facts(builder, between.first).then(() => assert.fail('answered'), (error) => error);
      assert.deepEqual([refusal.code, isOfOneMessage(refusal), refusal.message.includes(between.first.toString()), refusal.message.includes(STORED_TEXT)], ['bad-record', true, true, false], refusal.message);
      assert.deepEqual(await portOf(studioCritic).facts(studioCritic, between.first), {});
      assert.equal((await portOf(critic).show(critic, between.first)).text, 'first');
      assert.deepEqual(await portOf(critic).markRead(between.first, critic), { recorded: true });
      const next = await settles(signal, portOf(critic).nextUnread(critic, { session }), 'the next unread message is given');
      assert.equal(next.id.toString(), between.damaged[0].toString());
    });

    test('an undeliverable fact that cannot be read refuses only its message\'s facts, and the message is still handed unread to the member\'s session and read as any other', async ({ signal }) => {
      const { first } = between;
      await board.damageFact(first, 'undeliverable', { from: builder, to: critic });
      const refusal = await portOf(critic).facts(critic, first).then(() => assert.fail('answered'), (error) => error);
      assert.deepEqual([refusal.code, isOfOneMessage(refusal), refusal.message.includes(first.toString()), refusal.message.includes(STORED_TEXT)], ['bad-record', true, true, false], refusal.message);
      const handed = await settles(signal, portOf(critic).nextUnread(critic, { session }), 'the message is given');
      assert.deepEqual(given([handed]), [{ id: first.toString(), text: 'first' }]);
      assert.deepEqual(await portOf(critic).markRead(first, critic), { recorded: true });
      const next = await settles(signal, portOf(critic).nextUnread(critic, { session }), 'the next unread message is given');
      assert.equal(next.id.toString(), between.damaged[0].toString());
    });

    test("every member's requests are decided once each has met the damage", async ({ signal }) => {
      for (const id of between.damaged) {
        await portOf(critic).post({ from: critic, to: builder, text: 'a reply', replyTo: id }).catch((error) => assert.equal(error.code, 'bad-record'));
        await portOf(critic).markRead(id, critic);
      }
      for (const [from, to] of [[critic, builder], [builder, critic], [orchestrator, builder]]) {
        const { id, thread } = await settles(signal, portOf(from).post({ from, to, text: 'still delivered' }), `a post of ${from} is delivered`);
        assert.equal(thread.toString(), id.toString());
      }
    });
  });
}

/** The board's bound on a message out of reach in the case that waits for it, short so the case sees it pass. */
const SHORT_BOUND_MS = 1000;

/**
 * What every real board promises of the undeliverable fact of a message it cannot read: the decision
 * needs the message's recipient and delivery, never its text.
 *
 * @param {(options?: { leases?: object }) => Promise<object>} openBoard as `damagedRecordsSuite` takes it,
 *   its board also giving `placeRecordText(member, text)`, which puts `text` where the board keeps the
 *   member's record, and `forwarderLines()`, the lines its first forwarder printed
 * @param {string[]} damages as `damagedRecordsSuite` takes them
 */
export function damagedUndeliverableSuite(openBoard, damages) {
  describe('the undeliverable fact of a message the board holds and cannot read', () => {
    let board;
    afterEach(async () => {
      await board?.close();
    });

    test('a message whose post cannot be read, to a member no session of which is in reach, gets its undeliverable fact as a whole one beside it does', async ({ signal }) => {
      board = await openBoard({ leases: { undeliverable: SHORT_BOUND_MS } });
      await board.grant(GRANTS);
      await board.start();
      const whole = asId((await board.portAs(builder).post({ from: builder, to: critic, text: 'whole' })).id);
      const damaged = await board.placeDamaged(damages, { from: builder, to: critic });
      for (const id of [whole, ...damaged]) {
        const facts = await eventually(signal, () => board.portAs(builder).facts(builder, id), (held) => 'undeliverable' in held, `the message ${id} gets its undeliverable fact`);
        assert.equal(facts.undeliverable.state, 'deaf', id.toString());
      }
    });

    test("a member's record that cannot be read is said in the forwarder's output, and a message to the member gets its fact as one to a member with no record, deaf since a moment unknown", async ({ signal }) => {
      board = await openBoard({ leases: { undeliverable: SHORT_BOUND_MS } });
      await board.grant(GRANTS);
      await board.start();
      await board.placeRecordText(critic.toString(), 'not a record');
      const id = asId((await board.portAs(builder).post({ from: builder, to: critic, text: 'to a member whose record is damaged' })).id);
      const { undeliverable } = await eventually(signal, () => board.portAs(builder).facts(builder, id), (held) => 'undeliverable' in held, 'the message gets its undeliverable fact');
      assert.deepEqual([undeliverable.state, 'since' in undeliverable], ['deaf', false]);
      const said = (await board.forwarderLines()).flatMap(({ unreadable }) => (unreadable === undefined ? [] : [unreadable.record]));
      assert.ok(said.includes(`the record of ${critic}`), JSON.stringify(said));
    });
  });
}

const asId = (id) => BoardId.parse(id.toString());
