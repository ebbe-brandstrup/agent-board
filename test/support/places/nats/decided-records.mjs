import { connectWith } from '../../../../src/nats/connect.mjs';
import { mintUser } from '../../../../src/nats/credential.mjs';
import { forwarderPermissions } from '../../../../src/nats/permissions.mjs';
import { memberRecordAsTheForwarderReadsIt } from '../../../../src/nats/member-records.mjs';
import { append } from '../../../../src/nats/record.mjs';
import { natsReturnStore } from '../../../../src/nats/returning.mjs';
import { appendUndeliverable, wakeRecordAsRead } from '../../../../src/nats/undeliverable.mjs';
import { systemTiming } from '../../values/clock.mjs';

/**
 * Records `records`, facts about one message, on a NATS board as one decision of its forwarder's,
 * appended as a forwarder appends it under a user minted with a forwarder's permissions: so a case
 * records a fact no request of a member's asks for, as the forwarder's own rules do.
 *
 * @param {{ url: string, ca?: string, account: string, signingSeed: string }} server the board's server
 *   and account, as `newNatsBoard` gives them
 * @param {import('../../../../src/records.mjs').Fact[]} records
 * @param {{ from: import('../../../../src/member-id.mjs').MemberId, to: import('../../../../src/member-id.mjs').MemberId }} between
 *   whom the message the facts are about is between
 */
export function recordedAsDecided(server, records, between) {
  return asAForwarder(server, (client) => appendedAsDecided(client, records, between));
}

/**
 * Records `records` as `recordedAsDecided` does, with a forwarder's client, for a case that records many
 * decisions over one connection.
 */
export function appendedAsDecided(client, records, between) {
  const sayFault = (subject, error) => {
    throw new Error(`${subject}: ${error.message}`);
  };
  return append(client, { addressed: () => between }, { outcome: 'recorded', records }, sayFault);
}

/** Runs `work` with a client of a user minted with a forwarder's permissions on the board's server, closing it after. */
export async function asAForwarder(server, work) {
  const { credential } = await mintUser({ account: server.account, signingSeed: server.signingSeed, name: 'forwarder', permissions: forwarderPermissions() });
  const client = await connectWith({ server: server.url, ca: server.ca }, credential, systemTiming);
  try {
    return await work(client);
  } finally {
    await client.close();
  }
}

/**
 * Appends undeliverable facts about one message on a NATS board as its forwarder's pass appends
 * those it decided (`appendUndeliverable`), under a user minted with a forwarder's permissions.
 *
 * @param {{ url: string, ca?: string, account: string, signingSeed: string }} server as `newNatsBoard` gives it
 * @param {import('../../../../src/records.mjs').Fact[]} facts
 * @param {{ from: import('../../../../src/member-id.mjs').MemberId, to: import('../../../../src/member-id.mjs').MemberId }} between
 *   whom the message the facts are about is between
 */
export function undeliverableAppended(server, facts, between) {
  return asAForwarder(server, (client) => appendUndeliverable(client, facts.map((fact) => ({ fact, address: { ...between, id: fact.about } }))));
}

/**
 * Appends returned facts about one message or several between the same two members on a NATS board as its
 * forwarder's pass appends those it decided (`natsReturnStore`), under a user minted with a forwarder's
 * permissions.
 *
 * @param {{ url: string, ca?: string, account: string, signingSeed: string }} server as `newNatsBoard` gives it
 * @param {import('../../../../src/records.mjs').Fact[]} facts
 * @param {{ from: import('../../../../src/member-id.mjs').MemberId, to: import('../../../../src/member-id.mjs').MemberId }} between
 */
export function returnedAppended(server, facts, between) {
  const decided = facts.map((fact) => ({ fact, message: { id: fact.about, to: between.to, address: { ...between, id: fact.about } } }));
  return asAForwarder(server, (client) => natsReturnStore(client, () => {}).append(decided, async () => {}));
}

/**
 * The member's wake record as a NATS board's forwarder reads it (`wakeRecordAsRead`), under a user
 * minted with a forwarder's permissions.
 *
 * @param {{ url: string, ca?: string, account: string, signingSeed: string }} server
 * @param {import('../../../../src/member-id.mjs').MemberId} member
 */
export function wakeRecordAsTheForwarderReadsIt(server, member) {
  return asAForwarder(server, (client) => wakeRecordAsRead(client, member));
}

/**
 * The member's record as a NATS board's forwarder reads it (`memberRecordAsTheForwarderReadsIt`),
 * under a user minted with a forwarder's permissions: undefined where none is held.
 *
 * @param {{ url: string, ca?: string, account: string, signingSeed: string }} server
 * @param {import('../../../../src/member-id.mjs').MemberId} member
 * @throws {Error} where what is held cannot be read, saying why
 */
export async function memberRecordOf(server, member) {
  return recordOrWhy(await asAForwarder(server, (client) => memberRecordAsTheForwarderReadsIt(client, member)), member);
}

function recordOrWhy(read, member) {
  if ('unreadable' in read) throw new Error(`${member}'s record cannot be read: ${read.unreadable}`);
  return read.record;
}
