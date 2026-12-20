import { connect } from '@nats-io/transport-node';
import { readGrants } from '../local/grants-folder.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';
import { authenticatorOf, connectionLimits, connectWith, reasking } from './board-client.mjs';
import { mintCredential, mintUser } from './credential.mjs';
import { closingOf, connecting, whileOpenOn } from './failures.mjs';
import { BUCKETS } from './layout.mjs';
import { installationPermissions } from './permissions.mjs';
import { provisionBoard } from './provision.mjs';
import { revokedClaims, signedAccount } from './revocation.mjs';
import { SUBJECTS } from './subjects.mjs';
import { dateAt } from '../time-forms.mjs';

const REVOKING = { signingKey: 'text', operatorKey: 'text', system: 'text' };

/**
 * The doors of whoever runs a NATS installation of the board: `board issue`, `board revoke` and
 * `board provision`. Each takes its keys on standard input, never in an argument, the environment
 * or a file the board reads, and none of them is a member's.
 */

/**
 * `board issue`: mints a member's credential with an account signing key, read from standard input,
 * under the grants tables in a folder, read as the local board reads its own, and records the
 * credential's user key in the installation's `issued` bucket, so `board revoke` finds it by the
 * member's id.
 *
 * @param {{ server: string, issuer: string, ca?: string }} config the NATS board's configuration
 * @param {{ member: import('../member-id.mjs').MemberId, grants: string, input: string }} request
 * @param {import('../timing.mjs').Timing} timing the connection lease the connect takes
 * @returns {Promise<{ member: string, credential: string }>}
 * @throws {BoardRefusal} as `mintCredential` refuses, `bad-grants` as `readGrants` does, and
 *   `no-board` where the server cannot be reached to record the issue
 */
export async function issue(config, { member, grants, input }, timing) {
  const signingSeed = input.trim();
  const { credential, user } = await mintCredential({ account: config.issuer, signingSeed, grants: await readGrants(grants), member });
  await asInstallation(config, signingSeed, async (client) => (await client.bucket(BUCKETS.issued)).put(SUBJECTS.issued(member, user), ''), timing);
  return { member: member.toString(), credential };
}

/**
 * `board revoke`: puts every user key issued to a member on the account's revocation list, so the
 * server refuses each credential issued to the member until now, by the clock. It reads
 * `{ signingKey, operatorKey, system }` from standard input: an account signing key, with which it
 * reads the installation's record of what was issued; the operator's key the account's JWT is
 * signed with; and a credential of the system account, through which it reads the account's JWT
 * from the server and gives the server the revised one.
 *
 * @param {{ server: string, issuer: string, ca?: string }} config
 * @param {{ member: import('../member-id.mjs').MemberId, input: string }} request
 * @param {import('../timing.mjs').Timing} timing the clock "until now" is read on, and the connection lease the connects take
 * @param {{ transport?: (options: object) => Promise<object>, usersOf?: (keys: { signingKey: string }) => Promise<string[]> }} [made]
 *   `transport` makes the system connection and `usersOf` reads the user keys issued to the member,
 *   as the library and the installation's record do unless a case gives its own
 * @returns {Promise<{ revoked: string, users: string[] }>} the member and the user keys revoked
 * @throws {BoardRefusal} `bad-credential` for keys that are not what they are named as; `no-board`
 *   where the server cannot be reached; `board-failed` where it does not take the revised account
 */
export async function revoke(config, { member, input }, timing, { transport = connect, usersOf = (keys) => asInstallation(config, keys.signingKey.trim(), (client) => usersIssuedTo(client, member), timing) } = {}) {
  const now = dateAt(timing.clock.now());
  const keys = shaped(jsonOf(input), REVOKING, { code: 'bad-credential', what: 'the keys of a revocation' });
  const users = await usersOf(keys);
  await asSystem(config, keys.system, async (nc) => {
    const current = (await nc.request(`$SYS.REQ.ACCOUNT.${config.issuer}.CLAIMS.LOOKUP`, '')).string();
    const revised = await signedAccount(revokedClaims(current, users, now), keys.operatorKey.trim());
    const answer = (await nc.request('$SYS.REQ.CLAIMS.UPDATE', revised)).json();
    if (answer.error !== undefined) throw new BoardRefusal('board-failed', `the server did not take the revised account: ${answer.error.description}`);
  }, timing, transport);
  return { revoked: member.toString(), users };
}

async function usersIssuedTo(client, member) {
  const prefix = `$KV.${BUCKETS.issued}.${SUBJECTS.issuedTo(member).slice(0, -1)}`;
  const issued = await client.list(`KV_${BUCKETS.issued}`, `$KV.${BUCKETS.issued}.${SUBJECTS.issuedTo(member)}`, { lastPerSubject: true });
  return issued.map(({ subject }) => subject.slice(prefix.length));
}

/** Runs `work` as a user of the installation's own, minted with the signing key for this run alone. */
async function asInstallation(config, signingSeed, work, timing) {
  const { credential } = await mintUser({ account: config.issuer, signingSeed, name: 'installation', permissions: installationPermissions() });
  const client = await connectWith(config, credential, timing);
  try {
    return await client.whileOpen(work(client));
  } finally {
    await client.close();
  }
}

/**
 * `board provision`: makes the stream and buckets the board writes, where they are not made already,
 * as the user whose credential is read from standard input, which must be allowed to make streams.
 *
 * @param {{ server: string, ca?: string }} config
 * @param {{ input: string }} request
 * @param {import('../timing.mjs').Timing} timing the connection lease the connect takes
 * @returns {Promise<{ provisioned: string }>} the server
 * @throws {BoardRefusal} `bad-credential` for text that is not a credentials file's; `no-board` where the server cannot be reached;
 *   `bad-record` for a board that holds another build's records
 */
export async function provision(config, { input }, timing) {
  await asSystem(config, input, (nc) => provisionBoard(nc, config.server), timing);
  return { provisioned: config.server };
}

/** Runs `work` on a connection as the system account's user, its requests asked again where the server leaves one unanswered. */
export async function asSystem({ server, ca }, credential, work, { leases }, transport = connect) {
  const nc = await connecting(server, () => transport({ servers: server, authenticator: authenticatorOf(credential), ...connectionLimits(leases.connection), reconnect: false, ...(ca === undefined ? {} : { tls: { caFile: ca } }) }));
  try {
    return await whileOpenOn(nc, closingOf(nc, server), server)(work(reasking(nc)));
  } finally {
    await nc.close();
  }
}

function jsonOf(input) {
  try {
    return JSON.parse(input);
  } catch {
    throw new BoardRefusal('bad-credential', 'a revocation takes one JSON value on standard input');
  }
}
