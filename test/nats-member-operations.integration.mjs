import { describe, eventually, test, before, after } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { jetstreamManager } from '@nats-io/jetstream';
import { PORT_OPERATIONS } from '../src/adapter.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { finishRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { connectBoard } from '../src/nats/connect.mjs';
import { credentialFrom, mintUser } from '../src/nats/credential.mjs';
import { keep } from '../src/nats/keeper.mjs';
import { runNatsForwarder } from '../src/nats/forwarding.mjs';
import { BUCKETS, REQUESTS, STREAM } from '../src/nats/layout.mjs';
import { permissionsFor } from '../src/nats/permissions.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { postsNotCopiedYet } from '../src/nats/unread-entries.mjs';
import { MAX_TEXT_BYTES } from '../src/text-limit.mjs';
import { meaningOfState } from '../src/records.mjs';
import { BoardRefusal, isOfOneMessage } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { withPrompt } from '../src/turn-record.mjs';
import { timingOf } from '../src/timing.mjs';
import { timeText } from '../src/time-forms.mjs';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from './support/values/members.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { asTheAccount } from './support/places/nats/administrator.mjs';
import { memberRecordOf } from './support/places/nats/decided-records.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { KEPT_WAITING_BYTES, largeMailbox } from './support/places/nats/large-mailbox.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';

const natsServer = natsServerPerFile({ pending: KEPT_WAITING_BYTES });

/** The instant the case's wake is stamped with, taken from no clock. */
const AT_MS = 1_700_000_000_000;
/** The length of the case's waiter lease and turn claim. */
const RECORD_LEASE_MS = 60_000;
/**
 * The instant the record's events carry, later than any machine's clock: the heartbeat before them is
 * stamped with the machine's clock, and an event earlier than it would be left out as late.
 */
const RECORD_AT_MS = 4_102_444_800_000;
/** A redelivery lease other than the board's default, as an installation that sets `leases.redelivery` has. */
const CHANGED_REDELIVERY_MS = 45_000;

const [builder, critic, studioCritic, recorder] = [MEMBERS.builder, MEMBERS.critic, MEMBERS.studioCritic, RECORDER].map((id) => MemberId.parse(id));

/** The operations whose first argument is the member asked about, whoever asks. */
const ASKED_ABOUT_ANY_MEMBER = ['memberState', 'successorOf', 'present'];
/** What an operation that does not take the member it is asked as first is asked with, by its name. */
const askedAs = (member) => ({
  post: [{ from: member, to: critic, text: 'under another credential' }],
  markRead: [BoardId.fresh(systemClock), member],
});

/**
 * Every operation of the NATS board's port, run against a real server as the member whose
 * credential `board issue` gave it, so each request an operation makes is one the member's
 * permissions (`permissionsFor`) admit. A case against a stand-in client cannot show that.
 */
describe("the NATS board's operations under each member's issued credential", () => {
  let board;
  before(async () => {
    board = await newNatsBoard({ account: await natsServer.account() });
    await board.grant(GRANTS);
    await board.grant(RECORDER_GRANTS, 'recorder');
    await board.start();
  });
  after(() => board?.close());

  const portOf = (member, leases) => board.port(member, timingOf(leases, systemClock));

  test('every operation of the port is answered for the member it acts as, a take included once the redelivery lease is another than the listener was made under', async () => {
    const exercised = new Set();
    const [builders, critics, recorders] = [builder, critic, recorder].map((member) => recording(portOf(member), exercised));
    const first = await builders.post({ from: builder, to: critic, text: 'first' });
    assert.ok(first.thread !== undefined, JSON.stringify(first));
    assert.equal(await builders.mayPost(builder), true);
    await critics.heartbeat(critic, 60_000);
    assert.equal((await builders.present(critic)).present, true);

    const taken = await critics.take(critic);
    assert.equal(taken.message.id.toString(), first.id);
    await taken.ack();
    const second = await builders.post({ from: builder, to: critic, text: 'second' });
    const afterChange = recording(portOf(critic, { redelivery: CHANGED_REDELIVERY_MS }), exercised);
    assert.equal((await afterChange.take(critic)).message.id.toString(), second.id);
    assert.equal((await listenerOf(critic)).config.ack_wait, CHANGED_REDELIVERY_MS * 1_000_000);

    const receiver = BoardId.fresh(systemClock);
    const session = SessionId.parse('composition');
    await critics.recordBaseline(critic, { kind: 'waiter-armed', session, at: AT_MS, waiter: receiver, until: AT_MS + 60_000 });
    assert.equal((await critics.armedReceiver(critic))?.toString(), receiver.toString());
    await critics.startRun(critic, session);
    assert.deepEqual(await critics.conversationsUnder(critic), { prompted: [], holding: [] });
    assert.equal(await critics.unreadCount(critic, session), 2);
    assert.equal((await critics.nextUnread(critic, { session }))?.id.toString(), first.id);
    assert.equal(await critics.commitWake(critic, { session, ids: [first.id], at: AT_MS, follows: undefined }), true);
    assert.equal(await critics.lastWake(critic), AT_MS);
    const turn = await critics.changeTurn(critic, (record) => withPrompt(record, { id: first.id, turn: 't1', text: 'one' }));
    assert.deepEqual(await critics.turn(critic), turn);
    await critics.releaseHandOver(critic, { session, ids: [first.id] });
    assert.equal((await critics.nextUnread(critic, { session }))?.id.toString(), first.id);
    await critics.recordBaseline(critic, { kind: 'waiter-armed', session, at: RECORD_AT_MS, waiter: receiver, replaces: receiver, until: RECORD_AT_MS + RECORD_LEASE_MS });
    await critics.recordLayer(critic, { kind: 'turn-started', session, at: RECORD_AT_MS, turnLease: RECORD_LEASE_MS });
    const record = await memberRecordOf(board.server, critic);
    assert.deepEqual([record.session, record.turn], ['composition', 'in']);
    assert.deepEqual(await builders.memberState(critic), { state: 'working', since: timeText(RECORD_AT_MS), means: meaningOfState('working') });
    assert.equal(await builders.successorOf(critic), undefined);
    const own = await critics.ownPresence(critic);
    assert.deepEqual([own.present, own.receiver?.toString(), own.session], [true, receiver.toString(), 'composition']);

    assert.ok((await builders.members(builder)).some((member) => member.id.equals(critic) && member.state === 'working'));
    assert.deepEqual(await critics.markRead(first.id, critic), { recorded: true });
    assert.deepEqual(await critics.recordInTheLog(critic, { about: BoardId.parse(first.id), request: finishRequest() }), { recorded: true });
    assert.deepEqual(Object.keys(await critics.facts(critic, first.id)).sort(), ['delivered', 'read']);
    assert.deepEqual((await critics.thread(critic, BoardId.parse(first.id))).map(({ text }) => text), ['first']);
    assert.ok(Array.isArray((await critics.threads(critic, {})).threads));
    assert.equal((await critics.show(critic, first.id)).text, 'first');
    assert.deepEqual((await critics.posts(critic, builder)).map((post) => post.id.toString()), [first.id, second.id]);
    assert.deepEqual((await critics.inbox(critic, critic, { unread: true })).map((post) => post.id.toString()), [second.id]);
    const { records } = await recorders.records(recorder, {});
    assert.ok(records.some((record) => record.id?.toString() === second.id), JSON.stringify(records));

    assert.deepEqual([...exercised].sort(), [...PORT_OPERATIONS].sort());
  });

  test('every operation asked as another member than the credential is of is refused not-granted, saying whose credential it is, and not as of one message', async () => {
    const critics = portOf(critic);
    const operationsAs = PORT_OPERATIONS.filter((name) => !ASKED_ABOUT_ANY_MEMBER.includes(name));
    for (const name of operationsAs) {
      const asked = askedAs(builder)[name] ?? [builder, {}];
      const refusal = await critics[name](...asked).then((answer) => assert.fail(`${name} answered ${JSON.stringify(answer)}`), (error) => error);
      assert.ok(refusal instanceof BoardRefusal && refusal.code === 'not-granted' && !isOfOneMessage(refusal) && refusal.message.startsWith(`this credential is ${critic}'s, so it does not`), `${name}: ${refusal.stack}`);
    }
  });

  test("a post under a credential that lacks a permission the post uses is refused not-granted, saying to issue the credential again", async (t) => {
    const issued = permissionsFor(grantsFrom(GRANTS), builder);
    const ownSlots = `$JS.API.DIRECT.GET.${REQUESTS}.${SUBJECTS.requestsOf(builder)}`;
    assert.ok(issued.pub.allow.includes(ownSlots), ownSlots);
    const lacking = { ...issued, pub: { allow: issued.pub.allow.filter((subject) => subject !== ownSlots) } };
    const { credential } = await mintUser({ account: board.server.account, signingSeed: board.server.signingSeed, name: builder.toString(), permissions: lacking });
    const keeper = await keep(await credentialFrom(credential, { account: board.server.account }));
    t.after(keeper.close);
    const builders = board.port(builder, systemTiming, keeper.socket);
    await assert.rejects(
      builders.post({ from: builder, to: critic, text: 'never written' }),
      (error) => error instanceof BoardRefusal && error.code === 'not-granted' && /board issue/.test(error.message),
    );
  });

  test('a post by a member that may address no one is refused as not-granted with the board’s own reason', async () => {
    const recorders = portOf(recorder);
    await assert.rejects(
      recorders.post({ from: recorder, to: critic, text: 'hello?' }),
      (error) => error instanceof BoardRefusal && error.code === 'not-granted' && error.message === `${recorder} may not post to ${critic}`,
    );
  });

  test('A67 a member with more unread than the server keeps waiting for a connection is handed its oldest message', async () => {
    const [oldest] = await largeMailbox(board.server, { from: builder, to: studioCritic });
    const handed = await portOf(studioCritic).nextUnread(studioCritic, { session: SessionId.parse('a-large-mailbox') });
    assert.equal(handed.id.toString(), oldest.toString());
  });

  const listenerOf = (member) => asTheAccount(board.server, async (nc) => (await jetstreamManager(nc)).consumers.info(STREAM, SUBJECTS.listener(member)));
});

describe('an inbox on a NATS board, under a credential issued with its grant', () => {
  let board;
  before(async () => {
    board = await newNatsBoard({ account: await natsServer.account() });
    await board.grant(GRANTS);
  });
  after(() => board?.close());

  test('A65 an inbox of more than the server keeps waiting for a connection is listed whole, with --unread and without', async () => {
    const ids = await largeMailbox(board.server, { from: builder, to: studioCritic });
    for (const unread of [true, false]) {
      const listed = await board.port(studioCritic).inbox(studioCritic, studioCritic, { unread });
      assert.deepEqual(listed.map(({ id, text }) => [id.toString(), text.length]), ids.map((id) => [id.toString(), MAX_TEXT_BYTES]));
    }
  });
});

/*
 * The server copies a post among its member's unread entries some time after the board holds it, longest as it
 * starts again. Only the server shows what it writes on a copy, and a case makes the wait by having it copy nothing.
 */
describe('a post on a NATS board its server has not copied among the unread entries yet', () => {
  let board;
  before(async () => {
    board = await newNatsBoard({ account: await natsServer.account() });
    await board.grant(GRANTS);
    await board.start();
  });
  after(() => board?.close());

  test('the last entry left says where the copying got to, and a message delivered since is unread and waiting', async ({ signal }) => {
    const [builders, critics] = [builder, critic].map((member) => board.port(member));
    const session = SessionId.parse('before-the-copy');
    const post = async (text) => (await builders.post({ from: builder, to: critic, text })).id;
    const client = await connectBoard({ server: board.server.url }, board.envOf(critic.toString()).BOARD_KEEPER, systemTiming);
    const postedSinceTheLastCopy = async () => {
      const entries = await client.list(`KV_${BUCKETS.unread}`, `$KV.${BUCKETS.unread}.${SUBJECTS.unreadOf(critic)}`, { lastPerSubject: true, headersOnly: true });
      return (await postsNotCopiedYet(client, entries, SUBJECTS.postsTo(critic))).map(({ subject }) => SUBJECTS.parsePost(subject).id.toString());
    };
    try {
      const read = await post('read');
      await critics.markRead(read, critic);
      await eventually(signal, postedSinceTheLastCopy, (since) => since.length === 0, 'the server has copied the message');
      assert.equal(await critics.nextUnread(critic, { session, timeout: 0 }), undefined);
      assert.deepEqual(await postedSinceTheLastCopy(), []);

      await asTheAccount(board.server, async (nc) => (await jetstreamManager(nc)).streams.update(`KV_${BUCKETS.unread}`, { sources: [] }));
      const delivered = await post('delivered');
      assert.deepEqual(await postedSinceTheLastCopy(), [delivered]);
      assert.deepEqual((await critics.inbox(critic, critic, { unread: true })).map(({ id }) => id.toString()), [delivered]);
      assert.equal(await critics.unreadCount(critic, session), 1);
    } finally {
      await client.close();
    }
  });
});

/** The port, with the name of each operation called through it added to `exercised`. */
function recording(port, exercised) {
  return Object.fromEntries(PORT_OPERATIONS.map((name) => [name, (...args) => {
    exercised.add(name);
    return port[name](...args);
  }]));
}

test("a member lists whom it may address once the board's forwarder has said it forwards, though the forwarder is stopped as it says so", async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  const stopping = new AbortController();
  const config = { server: board.server.url, issuer: board.server.account };
  const ended = await runNatsForwarder(config, { grants: board.grantsFolder, input: board.server.signingSeed, watch: 50, emit: () => stopping.abort(), signal: stopping.signal, timing: systemTiming });
  assert.deepEqual(ended, { stopped: config.server });
  assert.ok((await board.port(MEMBERS.builder).members(builder)).some(({ id }) => id.equals(critic)));
});
