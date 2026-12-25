import { encodeUser, fmtCreds, parseCreds } from '@nats-io/jwt';
import { createUser, fromPublic, fromSeed } from '@nats-io/nkeys';
import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { claimsOf } from './jwt-claims.mjs';
import { MAX_CREDENTIAL_BYTES } from './layout.mjs';
import { permissionsFor } from './permissions.mjs';

/**
 * Mints one member's credential: a NATS user of its own, named by the member id, signed by the
 * account's signing key, whose permissions are the member's grants (`permissionsFor`). Each mint
 * gives a new user key, so one credential can be revoked without the member's others, and a
 * replacement needs no new signing key. It is issued now, by the clock.
 *
 * @param {object} input
 * @param {string} input.account the account's public key, which the credential is issued for
 * @param {string} input.signingSeed the seed of one of the account's signing keys
 * @param {import('../grants.mjs').Grants} input.grants
 * @param {MemberId} input.member
 * @returns {Promise<{ credential: string, user: string }>} the credential, as a NATS credentials
 *   file's text, and its user's public key
 * @throws {BoardRefusal} `not-granted` for a member the grants do not define; `bad-credential` for a
 *   signing seed that is not an account key's; `too-large` for grants that make a credential longer
 *   than `MAX_CREDENTIAL_BYTES`
 */
export async function mintCredential({ account, signingSeed, grants, member }) {
  const permissions = permissionsFor(grants, member);
  return mintUser({ account, signingSeed, name: member.toString(), permissions });
}

/**
 * Mints a credential for one of the installation's own users, such as its forwarder, with the
 * permissions given: a new user key, signed by the account's signing key.
 *
 * @param {{ account: string, signingSeed: string, name: string, permissions: object }} input
 * @returns {Promise<{ credential: string, user: string }>}
 * @throws {BoardRefusal} `bad-credential` for a signing seed that is not an account key's
 */
export async function mintUser({ account, signingSeed, name, permissions }) {
  const signer = accountKey(signingSeed);
  const user = createUser();
  const jwt = await encodeUser(name, user, account, permissions, { signer });
  refuseLongerThanALine(jwt, name);
  return { credential: new TextDecoder().decode(fmtCreds(jwt, user)), user: user.getPublicKey() };
}

function refuseLongerThanALine(jwt, name) {
  if (jwt.length <= MAX_CREDENTIAL_BYTES) return;
  throw new BoardRefusal('too-large', `${name}'s grants make a credential of ${jwt.length} bytes, longer than the ${MAX_CREDENTIAL_BYTES} a server's protocol line takes; grant it fewer members to address or read`);
}

/**
 * Reads a member's credential back, refusing one that is not whole or not issued for the configured
 * account.
 *
 * @param {string} text a credentials file's text
 * @param {{ account: string }} board the configured account's public key
 * @returns {Promise<{ jwt: string, user: import('@nats-io/nkeys').KeyPair, member: MemberId, permissions: object }>}
 * @throws {BoardRefusal} `bad-credential` for anything else
 */
export async function credentialFrom(text, { account }) {
  try {
    const { jwt, key, aid } = await parseCreds(new TextEncoder().encode(text));
    const claims = claimsOf(jwt);
    const user = fromSeed(new TextEncoder().encode(key));
    if (aid !== account) throw new Error(`it is issued for the account ${aid}, not ${account}`);
    if (claims.sub !== user.getPublicKey()) throw new Error('its seed is not its user');
    return Object.freeze({ jwt, user, member: MemberId.parse(claims.name), permissions: { pub: claims.nats.pub, sub: claims.nats.sub } });
  } catch (error) {
    throw new BoardRefusal('bad-credential', `not a member's credential for this board: ${error.message}`);
  }
}

/**
 * The user a credential is of, as a refusal names it to whoever gave the credential.
 *
 * @param {string} text a credentials file's text
 * @returns {Promise<string>} the user's name and public key
 */
export async function userOf(text) {
  const { jwt } = await parseCreds(new TextEncoder().encode(text));
  const { name, sub } = claimsOf(jwt);
  return `${name} (${sub})`;
}

function accountKey(seed) {
  try {
    const key = fromSeed(new TextEncoder().encode(seed));
    if (!key.getPublicKey().startsWith('A')) throw new Error('not an account key');
    fromPublic(key.getPublicKey());
    return key;
  } catch (error) {
    throw new BoardRefusal('bad-credential', `the signing key is not an account's signing key: ${error.message}`);
  }
}
