import { describe, test, beforeEach, afterEach, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { asAdministrator, UNREADABLE_HEADERS } from './support/places/nats/damaged-record.mjs';
import { ASKS, requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { isOfOneMessage } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';

const [orchestrator, builder, critic, studioCritic] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic, MEMBERS.studioCritic].map((id) => MemberId.parse(id));
const AT = '2026-12-08T10:00:00.000Z';
/**
 * The board's bound on a message out of reach in these cases: a century. The messages they place are
 * dated `AT`, earlier than the cases run, and their recipient has no receiver, so under the default
 * bound each would get an undeliverable fact these cases are not about.
 */
const PLACED_STAY_IN_REACH_MS = 100 * 365 * 24 * 60 * 60 * 1000;
const addressText = (address) => SUBJECTS.post(address).slice('board.post.'.length);
/** What heads an empty message no program of the board's writes: headers the client library refuses to read, and none. */
const DAMAGED_HEADERS = { 'headers nobody can read': UNREADABLE_HEADERS, 'no headers': undefined };

describe("a message of a stream's or a bucket's, other than a post, that cannot be read", () => {
  let board;
  beforeEach(async () => {
    board = await newNatsBoard({ leases: { undeliverable: PLACED_STAY_IN_REACH_MS } });
    await board.grant(GRANTS);
  });
  afterEach(async () => {
    await board?.close();
  });
  const placed = (subject, payload, headers) => asAdministrator(board.server, (js) => js.publish(subject, payload, { headers }));
  const portOf = (member) => board.port(member.toString());
  const refusedOf = (asked) => asked.then((answer) => assert.fail(`answered ${JSON.stringify(answer)}`), (error) => error);
  const said = async () => (await board.forwarderLines()).flatMap(({ unreadable }) => (unreadable === undefined ? [] : [unreadable.record]));

  for (const [what, headers] of Object.entries(DAMAGED_HEADERS)) {
    test(`a request, an issued key, a presence key and a forwarder's record under ${what}: the forwarder goes on, is seen to run, every member's posts are delivered, and the member's own heartbeat writes over its key`, async ({ signal }) => {
      await placed('$KV.issued.run/critic.=.UX', '', headers);
      await placed(`$KV.presence.${SUBJECTS.memberKey(critic)}`, '', headers);
      await placed(SUBJECTS.request(builder, 0), '', headers);
      await placed('$KV.forwarders.damaged', '', headers);
      await board.start();
      const [pid] = await board.forwarderPids();
      for (const [from, to] of [[builder, critic], [critic, builder], [orchestrator, builder]]) {
        const { thread } = await settles(signal, portOf(from).post({ from, to, text: 'delivered' }), `a post of ${from} is delivered`);
        assert.notEqual(thread, undefined);
      }
      assert.deepEqual(await settles(signal, portOf(builder).present(critic), 'another member asks'), { present: false });
      assert.equal((await settles(signal, portOf(critic).heartbeat(critic, 60_000), 'the member writes over its key')).present, true);
      assert.equal((await settles(signal, portOf(builder).present(critic), 'another member asks again')).present, true);
      assert.deepEqual(await board.forwarderPids(), [pid]);
      assert.ok((await said()).includes(`a request of ${builder}`), JSON.stringify(await said()));
    });

    test(`a recorded refusal under ${what} answers its request bad-record at once, as a refusal whose reason cannot be read`, async ({ signal }) => {
      await board.start();
      const id = BoardId.fresh(systemClock);
      await placed(SUBJECTS.refused(builder, requestFileName({ message: id })), '', headers);
      const refusal = await settles(signal, refusedOf(portOf(builder).post({ from: builder, to: critic, text: 'refused', id })), 'the post is answered');
      assert.deepEqual([refusal.code, /cannot read the reason/.test(refusal.message)], ['bad-record', true], refusal.message);
    });

    test(`a read held under ${what} is a read: the message is given to its member no more, and only its facts are refused`, async ({ signal }) => {
      await board.start();
      const { id } = await portOf(builder).post({ from: builder, to: critic, text: 'read' });
      await placed(SUBJECTS.fact(ASKS.read, { from: builder, to: critic, id: BoardId.parse(id.toString()) }), '', headers);
      assert.deepEqual(await settles(signal, portOf(critic).markRead(BoardId.parse(id.toString()), critic), 'the read is answered'), { recorded: true });
      assert.equal((await portOf(critic).show(critic, BoardId.parse(id.toString()))).text, 'read');
      const refusal = await settles(signal, refusedOf(portOf(builder).facts(builder, BoardId.parse(id.toString()))), 'the facts are answered');
      assert.deepEqual([refusal.code, isOfOneMessage(refusal)], ['bad-record', true]);
    });
  }

  const DAMAGED_INDEXES = {
    'text that is no address': () => ['SECRET'],
    "another message's address": (address) => [addressText({ ...address, id: BoardId.fresh(systemClock) })],
    'an address that holds no post': (address) => [addressText({ ...address, from: critic })],
    'nothing, under headers nobody can read': () => ['', UNREADABLE_HEADERS],
  };
  for (const [what, damaged] of Object.entries(DAMAGED_INDEXES)) {
    test(`a message whose id leads to ${what} is one message to everyone that may read it: shown, posted again, replied to and read, and unknown to any other`, async ({ signal }) => {
      await board.start();
      const address = { from: builder, to: critic, id: BoardId.fresh(systemClock) };
      const [index, headers] = damaged(address);
      await placed(SUBJECTS.id(address.id), index, headers);
      await placed(SUBJECTS.fact('delivered', address), serialiseRecord(newFact({ fact: 'delivered', about: address.id, by: builder, at: AT })));
      await placed(SUBJECTS.post(address), serialiseRecord(newPost({ ...address, text: 'whole', verifiedBy: 'credential', at: AT, threadOf: () => undefined })));
      assert.equal((await portOf(critic).show(critic, address.id)).text, 'whole');
      assert.equal((await settles(signal, portOf(builder).post({ from: builder, to: critic, text: 'whole', id: address.id }), 'the same post again is answered')).id.toString(), address.id.toString());
      const reply = await settles(signal, portOf(critic).post({ from: critic, to: builder, text: 'a reply', replyTo: address.id }), 'the reply is answered');
      assert.equal(reply.thread.toString(), address.id.toString());
      assert.deepEqual(await settles(signal, portOf(critic).markRead(address.id, critic), 'the read is answered'), { recorded: true });
      assert.deepEqual(Object.keys(await portOf(builder).facts(builder, address.id)).sort(), ['answered', 'delivered', 'read']);
      const unknown = await refusedOf(portOf(studioCritic).post({ from: studioCritic, to: builder, text: 'a reply', replyTo: address.id }));
      assert.equal(unknown.code, 'unknown-parent', unknown.message);
      assert.ok((await said()).includes(SUBJECTS.id(address.id)), JSON.stringify(await said()));
    });
  }

  test("a post under an id the board holds a fact of and no message is refused bad-record, naming the id, rather than tried at every pass, and the member's next post is delivered", async ({ signal }) => {
    await board.start();
    const id = BoardId.fresh(systemClock);
    await placed(SUBJECTS.fact('delivered', { from: builder, to: critic, id }), 'SECRET');
    const refusal = await settles(signal, refusedOf(portOf(builder).post({ from: builder, to: critic, text: 'under it', id })), 'the post is answered');
    assert.deepEqual([refusal.code, refusal.message.includes(id.toString()), refusal.message.includes('SECRET')], ['bad-record', true, false], refusal.message);
    assert.notEqual((await settles(signal, portOf(builder).post({ from: builder, to: critic, text: 'next' }), 'the next post is delivered')).thread, undefined);
    assert.ok((await said()).includes(SUBJECTS.id(id)), JSON.stringify(await said()));
  });
});
