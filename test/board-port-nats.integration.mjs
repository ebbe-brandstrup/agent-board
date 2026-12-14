import { connect, credsAuthenticator, headers } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { a22State } from './support/places/a22-state.mjs';
import { boardPortSuite } from './support/places/board-port-suite.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';
import { requestFileName } from '../src/forwarder/requests.mjs';
import { MemberId } from '../src/member-id.mjs';
import { REQUEST_NAME_HEADER, SLOTS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { postTo } from './support/values/local/outbox-requests.mjs';
import { MEMBERS } from './support/values/members.mjs';

const natsServer = natsServerPerFile();

/** The NATS board, an account of its own on the file's server for each case; each port acts under its member's issued credential. */
async function openNatsBoard() {
  const board = await newNatsBoard({ account: await natsServer.account() });
  return {
    portAs: (member) => board.port(member),
    grant: (table, name) => board.grant(table, name),
    start: () => board.start(),
    stop: () => board.stop(),
    fillOutbox: (member) => fillSlots(board.server, member),
    placeRecordText: (member, text) => board.placeRecordText(member, text),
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
