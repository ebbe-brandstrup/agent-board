import { connectWith } from '../../../../src/nats/connect.mjs';
import { mintUser } from '../../../../src/nats/credential.mjs';
import { forwarderPermissions } from '../../../../src/nats/permissions.mjs';
import { append } from '../../../../src/nats/record.mjs';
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
export async function recordedAsDecided(server, records, between) {
  const { credential } = await mintUser({ account: server.account, signingSeed: server.signingSeed, name: 'forwarder', permissions: forwarderPermissions() });
  const client = await connectWith({ server: server.url, ca: server.ca }, credential, systemTiming);
  const sayFault = (subject, error) => {
    throw new Error(`${subject}: ${error.message}`);
  };
  try {
    await append(client, { addressed: () => between }, { outcome: 'recorded', records }, sayFault);
  } finally {
    await client.close();
  }
}
