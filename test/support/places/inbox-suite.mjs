import { describe, test, beforeEach, afterEach } from '../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS, RECORDER } from '../values/members.mjs';
import { BoardId } from '../../../src/ids.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { newFact } from '../../../src/records.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';
import { SessionId } from '../../../src/session-id.mjs';

const [orchestrator, builder, critic, recorder] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic, RECORDER].map((id) => MemberId.parse(id));
const session = SessionId.parse('session-one');
const AT = '2026-12-01T10:05:00.000Z';
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/** `GRANTS`, with the orchestrator reading the critic's inbox and nobody's posts, so what it is shown of the critic's messages it is shown by that grant. */
const INBOX_GRANTS = { members: { ...GRANTS.members, [orchestrator]: { address: [builder, critic], inbox: [critic] } } };

/**
 * What every real board promises of a member's inbox through the port: who is given it, what it holds
 * read whole or unread alone, that reading it changes nothing, and that it is among a recorder's records.
 * What an item is, and which messages are unread, are the core's rules, proven by its unit cases.
 *
 * Each case opens a board of its own, grants it `INBOX_GRANTS` and starts its forwarder.
 *
 * @param {() => Promise<object>} openBoard as `returnedSuite` takes it
 */
export function inboxSuite(openBoard) {
  describe("a member's inbox", () => {
    let board;
    beforeEach(async () => {
      board = await openBoard();
      await board.grant(INBOX_GRANTS);
      await board.start();
    });
    afterEach(() => board.close());

    const post = async (text, { from = builder, to = critic } = {}) => BoardId.parse(String((await board.portAs(from).post({ from, to, text })).id));
    const inbox = (reader, whose, unread = false) => board.portAs(reader).inbox(reader, whose, { unread });
    const idsIn = async (...asked) => (await inbox(...asked)).map(({ id }) => id.toString());

    test('A56 a member lists its own inbox, and another\'s under a grant alone, which shows it a message and its facts and does not let it mark one read', async () => {
      const id = await post('to the critic');
      await post('to the builder', { from: critic, to: builder });
      assert.deepEqual([await idsIn(critic, critic), await idsIn(orchestrator, critic)], [[id.toString()], [id.toString()]]);
      await assert.rejects(inbox(builder, critic), refusedAs('not-granted'));
      await assert.rejects(inbox(orchestrator, builder, true), refusedAs('not-granted'));
      const orchestrators = board.portAs(orchestrator);
      assert.equal((await orchestrators.show(orchestrator, id)).text, 'to the critic');
      assert.equal(typeof (await orchestrators.facts(orchestrator, id)).delivered, 'string');
      await assert.rejects(orchestrators.markRead(id, orchestrator), refusedAs('not-granted'));
    });

    test('A57 unread leaves out a read and a returned message and keeps an undeliverable one, oldest first, and the whole inbox gives all with their facts', async () => {
      const [first, wasRead, returned, undelivered, last] = [await post('first'), await post('read'), await post('returned'), await post('undeliverable'), await post('last')];
      assert.deepEqual(await board.portAs(critic).markRead(wasRead, critic), { recorded: true });
      const between = { from: builder, to: critic };
      await board.appendReturned([newFact({ fact: 'returned', about: returned, by: critic, at: AT, successor: orchestrator })], between);
      await board.appendUndeliverable([newFact({ fact: 'undeliverable', about: undelivered, by: critic, at: AT, state: 'offline' })], between);
      assert.deepEqual(await idsIn(critic, critic, true), [first, undelivered, last].map(String));
      assert.deepEqual((await inbox(critic, critic)).map(({ id, text, facts }) => [id.toString(), text, Object.keys(facts).sort()]), [
        [first.toString(), 'first', ['delivered']],
        [wasRead.toString(), 'read', ['delivered', 'read']],
        [returned.toString(), 'returned', ['delivered', 'returned']],
        [undelivered.toString(), 'undeliverable', ['delivered', 'undeliverable']],
        [last.toString(), 'last', ['delivered']],
      ]);
    });

    test('an inbox read changes nothing', async () => {
      const id = await post('still waiting');
      for (const reader of [critic, orchestrator]) for (const unread of [true, false]) assert.deepEqual(await idsIn(reader, critic, unread), [id.toString()]);
      const critics = board.portAs(critic);
      assert.equal(await critics.unreadCount(critic, session), 1);
      assert.equal((await critics.take(critic, {})).message.id.toString(), id.toString());
      assert.deepEqual(Object.keys(await critics.facts(critic, id)), ['delivered']);
    });

    test('A59 a member that posts to nobody is given, in its records, the messages to a member whose inbox it may read', async () => {
      await board.grant({ members: { [recorder]: { inbox: [critic] } } }, 'recorder');
      const id = await post('to the critic');
      await post('to the builder', { from: critic, to: builder });
      const { records } = await board.portAs(recorder).records(recorder, {});
      const given = records.map((record) => (record.kind === 'post' ? record.id.toString() : `${record.about} ${record.fact}`));
      assert.deepEqual(given, [id.toString(), `${id} delivered`]);
    });
  });
}
