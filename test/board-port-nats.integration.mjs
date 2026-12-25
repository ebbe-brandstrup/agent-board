import { connect, credsAuthenticator, headers } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { a22State } from './support/places/a22-state.mjs';
import { boardPortSuite } from './support/places/board-port-suite.mjs';
import { damagedRecordsSuite, damagedUndeliverableSuite } from './support/places/damaged-records-suite.mjs';
import { undeliverableSuite } from './support/places/undeliverable-suite.mjs';
import { recordsSuite } from './support/places/records-suite.mjs';
import { threadsSuite } from './support/places/threads-suite.mjs';
import { membersSuite } from './support/places/members-suite.mjs';
import { threadReadsSuite } from './support/places/thread-reads-suite.mjs';
import { damagesOnServer, damageFact, placeDamaged } from './support/places/nats/damaged-record.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { memberRecordOf, recordedAsDecided, undeliverableAppended, wakeRecordAsTheForwarderReadsIt } from './support/places/nats/decided-records.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';
import { requestFileName } from '../src/forwarder/requests.mjs';
import { MemberId } from '../src/member-id.mjs';
import { REQUEST_NAME_HEADER, SLOTS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { postTo } from './support/values/local/outbox-requests.mjs';
import { MEMBERS } from './support/values/members.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';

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
    wakeRecordAsTheForwarderReadsIt: (member) => wakeRecordAsTheForwarderReadsIt(board.server, member),
    recordOf: (member) => memberRecordOf(board.server, member),
    close: () => board.close(),
  };
}

/** Writes a post request to the critic into every one of the member's slots, named as a member's command names it, through the account's own user. */
async function fillSlots({ url, admin }, member) {
  const nc = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  try {
    const js = (await jetstreamManager(nc)).jetstream();
    for (let slot = 0; slot < SLOTS; slot += 1) {
      const { asked, text } = postTo(MemberId.parse(MEMBERS.critic), 'waiting');
      await js.publish(SUBJECTS.request(member, slot), text, { headers: named(requestFileName(asked)) });
    }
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
damagedRecordsSuite(openNatsBoard, damagesOnServer);
damagedUndeliverableSuite(openNatsBoard, damagesOnServer);

/** The timing a command opens the board with: the machine's clock, and the deadline its time limit sets from now, where it has one. */
function timingFor(command) {
  if (command === undefined) return undefined;
  const { clock } = systemTiming;
  return timingOf(undefined, clock, { deadline: clock.now() + command.timeLimit });
}
