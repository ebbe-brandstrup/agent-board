import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { connect, credsAuthenticator, headers } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { a22State } from './support/places/a22-state.mjs';
import { boardPortSuite } from './support/places/board-port-suite.mjs';
import { damagedRecordsSuite, damagedUndeliverableSuite } from './support/places/damaged-records-suite.mjs';
import { returnedSuite } from './support/places/returned-suite.mjs';
import { undeliverableSuite } from './support/places/undeliverable-suite.mjs';
import { recordsSuite } from './support/places/records-suite.mjs';
import { threadsSuite } from './support/places/threads-suite.mjs';
import { membersSuite } from './support/places/members-suite.mjs';
import { threadReadsSuite } from './support/places/thread-reads-suite.mjs';
import { damagesOnServer, damageFact, placeDamaged } from './support/places/nats/damaged-record.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { memberRecordOf, recordedAsDecided, returnedAppended, undeliverableAppended, wakeRecordAsTheForwarderReadsIt } from './support/places/nats/decided-records.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';
import { requestFileName } from '../src/forwarder/requests.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BUCKETS, REQUEST_NAME_HEADER, SLOTS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { postTo } from './support/values/local/outbox-requests.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { BoardId } from '../src/ids.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';

const natsServer = natsServerPerFile();

/** The NATS board, an account of its own on the file's server for each case, under the factory's `options`; each port acts under its member's issued credential. */
async function openNatsBoard(options) {
  const board = await newNatsBoard({ ...options, account: await natsServer.account() });
  return {
    portAs: (member, command) => board.port(member, timingFor(command)),
    holdDelivery: () => board.holdDelivery(),
    grant: (table, name) => board.grant(table, name),
    writeTable: (name, table) => board.writeGrantsText(name, JSON.stringify(table)),
    start: () => board.start(),
    stop: () => board.stop(),
    fillOutbox: (member) => fillSlots(board.server, member),
    placeRecordText: (member, text) => board.placeRecordText(member, text),
    forwarderLines: () => board.forwarderLines(),
    placeDamaged: (damages, between) => placeDamaged(board.server, damages, between),
    damageFact: (id, fact, between) => damageFact(board.server, { ...between, id }, fact),
    recordAsDecided: (records, between) => recordedAsDecided(board.server, records, between),
    appendUndeliverable: (facts, between) => undeliverableAppended(board.server, facts, between),
    appendReturned: (facts, between) => returnedAppended(board.server, facts, between),
    unreadKeysOf: (member) => unreadKeysOf(board.server, member),
    wakeRecordAsTheForwarderReadsIt: (member) => wakeRecordAsTheForwarderReadsIt(board.server, member),
    recordOf: (member) => memberRecordOf(board.server, member),
    close: () => board.close(),
  };
}

/** Writes a post request to the critic into every one of the member's slots, named as a member's command names it, through the account's own user. */
function fillSlots(server, member) {
  return asTheAccount(server, async (nc) => {
    const js = (await jetstreamManager(nc)).jetstream();
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const { asked, text } = postTo(MemberId.parse(MEMBERS.critic), 'waiting');
      await js.publish(SUBJECTS.request(member, slot), text, { headers: named(requestFileName(asked)) });
    }
  });
}

/** The keys the `unread` bucket's stream holds a message on for the member, one removed among them until its marker lapses, as the server gives them in one answer to the account's own user. */
function unreadKeysOf(server, member) {
  const prefix = `$KV.${BUCKETS.unread}.`;
  return asTheAccount(server, async (nc) => {
    const { state } = await (await jetstreamManager(nc)).streams.info(`KV_${BUCKETS.unread}`, { subjects_filter: `${prefix}${SUBJECTS.unreadOf(member)}` });
    return Object.keys(state.subjects ?? {}).map((subject) => subject.slice(prefix.length));
  });
}

async function asTheAccount({ url, admin }, work) {
  const nc = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  try {
    return await work(nc);
  } finally {
    await nc.close();
  }
}

function named(name) {
  const named = headers();
  named.set(REQUEST_NAME_HEADER, name);
  return named;
}

boardPortSuite(openNatsBoard, { capabilities: newNatsBoard.capabilities, verifiesSenders: newNatsBoard.verifiesSenders });
a22State(openNatsBoard);
recordsSuite(openNatsBoard);
threadsSuite(openNatsBoard);
membersSuite(openNatsBoard);
threadReadsSuite(openNatsBoard);
undeliverableSuite(openNatsBoard);
returnedSuite(openNatsBoard);
damagedRecordsSuite(openNatsBoard, damagesOnServer);
damagedUndeliverableSuite(openNatsBoard, damagesOnServer);

/* What a forwarder leaves on NATS, whose record and unread entries are streams of their own that no one write changes together. */
describe("a retired member's messages on NATS, returned by a forwarder that ended or beside another", () => {
  const [orchestrator, builder, critic] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
  const RETIRED = { members: { ...GRANTS.members, [critic]: { ...GRANTS.members[critic], retiredTo: orchestrator.toString() } } };
  const AT = '2026-12-01T10:05:00.000Z';
  const session = SessionId.parse('session-one');
  let board;
  beforeEach(async () => {
    board = await openNatsBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  const post = async (text) => BoardId.parse(String((await board.portAs(builder).post({ from: builder, to: critic, text })).id));
  const factsOf = (id) => board.portAs(builder).facts(builder, id);
  const isReturned = (signal, id) => eventually(signal, () => factsOf(id), (facts) => 'returned' in facts, `the message ${id} is returned`);
  /** Records a return of the message as a forwarder that ended before it took the message off the unread list leaves it. */
  const returnedWithItsEntryLeft = async (signal, id) => {
    await board.recordAsDecided([newFact({ fact: 'returned', about: id, by: critic, at: AT, successor: orchestrator })], { from: builder, to: critic });
    await eventually(signal, () => board.unreadKeysOf(critic), (keys) => keys.length === 1, 'its entry is left');
  };

  test('A54 a returned message whose entry was left behind is neither counted nor handed over, its member not retired', async ({ signal }) => {
    await returnedWithItsEntryLeft(signal, await post('returned'));
    const critics = board.portAs(critic);
    assert.equal(await critics.unreadCount(critic, session), 0);
    const later = await post('posted after it');
    assert.equal(String((await critics.nextUnread(critic, { session })).id), String(later));
  });

  test("A53 the next forwarder's first pass takes a retired member's left entry off the list", async ({ signal }) => {
    const id = await post('returned');
    await board.stop();
    await returnedWithItsEntryLeft(signal, id);
    await board.grant(RETIRED);
    await board.start();
    await eventually(signal, () => board.unreadKeysOf(critic), (keys) => keys.length === 0, 'the entry is taken off the list');
    assert.equal((await factsOf(id)).returned.at, AT, 'the return stays as it was written');
  });

  test('A68 a message another forwarder recorded for a member after its retirement was settled is returned', async ({ signal }) => {
    const first = await post('unread as its member is retired');
    await board.grant(RETIRED);
    await isReturned(signal, first);
    const late = BoardId.fresh(systemClock);
    const recorded = [
      newPost({ id: late, from: builder, to: critic, text: 'taken under older tables', verifiedBy: 'credential', at: AT, threadOf: () => undefined }),
      newFact({ fact: 'delivered', about: late, by: builder, at: AT }),
    ];
    await board.recordAsDecided(recorded, { from: builder, to: critic });
    assert.equal(String((await isReturned(signal, late)).returned.successor), String(orchestrator));
  });
});

/** The timing a command opens the board with: the machine's clock, and the deadline its time limit sets from now, where it has one. */
function timingFor(command) {
  if (command === undefined) return undefined;
  const { clock } = systemTiming;
  return timingOf(undefined, clock, { deadline: clock.now() + command.timeLimit });
}
