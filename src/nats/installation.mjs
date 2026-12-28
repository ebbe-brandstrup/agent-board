import { connect } from '@nats-io/transport-node';
import { readGrants } from '../local/grants-folder.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';
import { reasking, requestingBy } from './asking-again.mjs';
import { settling } from './settled-requests.mjs';
import { authenticatorOf, connectionLimits, connectWith, transportFor } from './connect.mjs';
import { mintCredential, mintUser, refusalOfAnIssued, userOf } from './credential.mjs';
import { closingOf, connecting, requestNotPermitted, whileOpenOn } from './failures.mjs';
import { BUCKETS } from './layout.mjs';
import { installationPermissions } from './permissions.mjs';
import { provisionBoard } from './provision.mjs';
import { revokedClaims, signedAccount } from './revocation.mjs';
import { turnTaken } from './revocation-turn.mjs';
import { SUBJECTS } from './subjects.mjs';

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
 * member's id. It then connects once with the credential, asking for nothing, and gives it only where
 * the server took it: the server reached, as it is set then. The key is recorded first, so whatever
 * was ever usable can be revoked, one refused for the connection included.
 *
 * @param {{ server: string, issuer: string, ca?: string }} config the NATS board's configuration
 * @param {{ member: import('../member-id.mjs').MemberId, grants: string, input: string }} request
 * @param {import('../timing.mjs').Timing} timing the connection lease the connect takes
 * @returns {Promise<{ member: string, credential: string }>}
 * @throws {BoardRefusal} as `mintCredential` refuses, `bad-grants` as `readGrants` does, and
 *   `no-board` where the server cannot be reached to record the issue, or, as `refusalOfAnIssued` says,
 *   where it does not take the credential
 */
export async function issue(config, { member, grants, input }, timing) {
  const signingSeed = input.trim();
  const { credential, user, bytes } = await mintCredential({ account: config.issuer, signingSeed, grants: await readGrants(grants), member });
  await asInstallation(config, signingSeed, async (client) => (await client.bucket(BUCKETS.issued)).put(SUBJECTS.issued(member, user), ''), timing);
  await provenByConnecting(config, { member, credential, bytes }, timing);
  return { member: member.toString(), credential };
}

/** Connects once with a credential just issued, and closes; fails as `refusalOfAnIssued` says where the server does not take it. */
async function provenByConnecting(config, { member, credential, bytes }, timing) {
  try {
    await (await connectWith(config, credential, timing)).close();
  } catch (error) {
    throw refusalOfAnIssued(error, { member, bytes });
  }
}

/** How many connection leases a revocation may take once it has reached the server: one for a run before it that stopped, and one of its own. */
const LEASES_TO_REVOKE = 2;

const REVOKING_NEEDS = 'a revocation takes a system user that may publish to `$SYS.REQ.>`';
const PROVISIONING_NEEDS = 'provisioning takes a user that may make streams and buckets';
const INSTALLATION_NEEDS = 'the board mints that user for this command alone, with the account signing key it was given';

/**
 * `board revoke`: puts every user key the installation's record holds as issued to a member on the
 * account's revocation list, so the server refuses each credential issued to the member until now,
 * for good and whatever any clock shows. One issued while this runs may miss that reading, and is
 * then issued after it. It reads `{ signingKey, operatorKey, system }` from standard input: an
 * account signing key, with which it reads the installation's record of what was issued; the
 * operator's key the account's JWT is signed with; and a credential of the system account, through
 * which it reads the account's JWT from the server and gives the server the revised one.
 *
 * Runs at once change the account one after another (`turnTaken`), so none undoes another's
 * revocation, and a run that stopped at any point keeps none after it from revoking for longer than
 * a connection lease. It answers only once the server holds the revised account. A refusal after the
 * server was asked says that a credential may still be accepted and what to run. Another tool that
 * replaces the account's JWT meanwhile takes no turn, and can undo a revocation.
 *
 * @param {{ server: string, issuer: string, ca?: string }} config
 * @param {{ member: import('../member-id.mjs').MemberId, input: string }} request
 * @param {import('../timing.mjs').Timing} timing the clock the revised account is stamped and waits
 *   are made on, and the connection lease: each of the two connects takes one, and the rest two
 * @param {{ transport?: (options: object) => Promise<object>, usersOf?: (client: object) => Promise<string[]> }} [made]
 *   `transport` makes the system connection and `usersOf` reads the user keys issued to the member,
 *   as the library and the installation's record do unless a case gives its own
 * @returns {Promise<{ revoked: string, users: string[] }>} the member and the user keys revoked
 * @throws {BoardRefusal} `bad-credential` for keys that are not what they are named as; `no-board`
 *   where the server cannot be reached or the connection closes; `not-granted` where the system user
 *   may not do what a revocation asks; `board-failed` where the server does not take the revised
 *   account, or the revocation was not made in time
 */
export async function revoke(config, { member, input }, timing, { transport = connect, usersOf = (client) => usersIssuedTo(client, member) } = {}) {
  const keys = shaped(jsonOf(input), REVOKING, { code: 'bad-credential', what: 'the keys of a revocation' });
  try {
    const users = await asInstallation(config, keys.signingKey.trim(), (client) => asSystem(config, keys.system, (nc) => withinTheLeases(timing, async () => {
      const issued = await usersOf(client);
      await turnTaken(client, nc, { clock: timing.clock, lease: timing.leases.connection });
      await accountRevised(config, nc, (accountJwt) => signedAccount(revokedClaims(accountJwt, issued, timing.clock.now()), keys.operatorKey.trim()));
      return issued;
    }), timing, { needs: REVOKING_NEEDS, transport }), timing);
    return { revoked: member.toString(), users };
  } catch (error) {
    throw unconfirmed(error, member);
  }
}

/** Gives the server the account's JWT as `revise` makes it from the one the server holds. */
async function accountRevised({ issuer }, nc, revise) {
  const held = (await nc.request(`$SYS.REQ.ACCOUNT.${issuer}.CLAIMS.LOOKUP`, '')).string();
  const answer = (await nc.request('$SYS.REQ.CLAIMS.UPDATE', revise(held))).json();
  if (answer.error !== undefined) throw new BoardRefusal('board-failed', `the server did not take the revised account: ${answer.error.description}`);
}

/** Runs `work`, refusing `board-failed` where it takes longer than a revocation may. */
async function withinTheLeases({ clock, leases }, work) {
  const bound = LEASES_TO_REVOKE * leases.connection;
  const done = new AbortController();
  const tooLate = clock.sleep(bound, { signal: done.signal }).then(() => {
    throw new BoardRefusal('board-failed', `the revocation was not made within ${bound} ms`);
  });
  try {
    return await Promise.race([work(), tooLate]);
  } finally {
    done.abort();
  }
}

/** A failed revocation's refusal, saying what is not known and what to do; a credential's own refusal, and any error that is no refusal, as it is. */
function unconfirmed(error, member) {
  if (!(error instanceof BoardRefusal) || error.code === 'bad-credential') return error;
  return new BoardRefusal(error.code, `${error.message}; a credential of ${member} may still be accepted, so run \`board revoke --as ${member}\` again, until it answers \`revoked\``);
}

async function usersIssuedTo(client, member) {
  const prefix = `$KV.${BUCKETS.issued}.${SUBJECTS.issuedTo(member).slice(0, -1)}`;
  const issued = await client.list(`KV_${BUCKETS.issued}`, `$KV.${BUCKETS.issued}.${SUBJECTS.issuedTo(member)}`, { lastPerSubject: true });
  return issued.map(({ subject }) => subject.slice(prefix.length));
}

/** Runs `work` as a user of the installation's own, minted with the signing key for this run alone; a request it may not make is refused as `namingItsUser` says. */
async function asInstallation(config, signingSeed, work, timing) {
  const { credential } = await mintUser({ account: config.issuer, signingSeed, name: 'installation', permissions: installationPermissions() });
  const client = await connectWith(config, credential, timing, { transport: namingItsUser(transportFor(config.server), credential, INSTALLATION_NEEDS) });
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
  await asSystem(config, input, (nc) => provisionBoard(nc, config.server), timing, { needs: PROVISIONING_NEEDS });
  return { provisioned: config.server };
}

/**
 * Runs `work` on a connection as the user whose credential whoever runs the installation gave, its
 * requests asked again, for the connection lease at most, where the server leaves one unanswered. A request the user may not make is
 * refused as `namingItsUser` says, with `needs`, what the work takes of its user.
 */
export async function asSystem({ server, ca }, credential, work, { clock, leases }, { needs, transport = connect } = {}) {
  const nc = await connecting(server, () => namingItsUser(settling(transport), credential, needs)({ servers: server, authenticator: authenticatorOf(credential), ...connectionLimits(leases.connection), reconnect: false, ...(ca === undefined ? {} : { tls: { caFile: ca } }) }));
  try {
    return await whileOpenOn(nc, closingOf(nc, server), server)(work(reasking(nc, { clock, within: leases.connection })));
  } finally {
    await nc.close();
  }
}

/**
 * The connections `transport` makes, for the user whose credential is given: a request the server
 * does not permit that user is refused `not-granted`, naming the user, what it may not do, and
 * `needs`. Each connection names its own user, so work that uses two says which was refused.
 */
function namingItsUser(transport, credential, needs) {
  return async (options) => {
    const nc = await transport(options);
    const request = async (...asked) => {
      try {
        return await nc.request(...asked);
      } catch (error) {
        throw (await notPermitted(error, credential, needs)) ?? error;
      }
    };
    return requestingBy(nc, request);
  };
}

/** @returns {Promise<BoardRefusal | undefined>} undefined for an error that is no refusal of a request */
async function notPermitted(error, credential, needs) {
  const refused = requestNotPermitted(error);
  if (refused === undefined) return undefined;
  const asking = refused.operation === 'subscription' ? 'subscribe' : 'publish';
  return new BoardRefusal('not-granted', `the user ${await userOf(credential)} may not ${asking} to \`${refused.subject}\`; ${needs}`);
}

function jsonOf(input) {
  try {
    return JSON.parse(input);
  } catch {
    throw new BoardRefusal('bad-credential', 'a revocation takes one JSON value on standard input');
  }
}
