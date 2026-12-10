import { decode, encodeAccount } from '@nats-io/jwt';
import { fromSeed } from '@nats-io/nkeys';
import { BoardRefusal } from '../refusal.mjs';

/**
 * The account's claims with users added to its revocation list: the server refuses every
 * credential of each of them issued at or before `at`. Every other claim, and every earlier
 * revocation, is kept.
 *
 * @param {string} accountJwt the account's JWT as the server holds it
 * @param {string[]} users the public keys of the users to revoke
 * @param {Date} at when the revocation takes effect
 * @returns {{ name: string, account: string, claims: object }} what the account's JWT is re-signed with
 * @throws {BoardRefusal} `bad-credential` for text that is not an account's JWT
 */
export function revokedClaims(accountJwt, users, at) {
  const claims = accountClaimsOf(accountJwt);
  const revoked = Object.fromEntries(users.map((user) => [user, Math.floor(at.getTime() / 1000)]));
  const revocations = { ...(claims.nats.revocations ?? {}), ...revoked };
  return { name: claims.name, account: claims.sub, claims: { ...claims.nats, revocations } };
}

/**
 * Signs the account's revised claims with the operator's key, as the server takes an account's JWT.
 *
 * @param {{ name: string, account: string, claims: object }} revised as `revokedClaims` gives it
 * @param {string} operatorSeed the seed of the operator's key, or of one of its signing keys
 * @returns {Promise<string>} the account's new JWT
 * @throws {BoardRefusal} `bad-credential` for a seed that is not an operator's
 */
export async function signedAccount({ name, account, claims }, operatorSeed) {
  let operator;
  try {
    operator = fromSeed(new TextEncoder().encode(operatorSeed));
  } catch (error) {
    throw new BoardRefusal('bad-credential', `the operator key is not a key's seed: ${error.message}`);
  }
  if (!operator.getPublicKey().startsWith('O')) throw new BoardRefusal('bad-credential', 'the operator key is not an operator\'s key');
  return encodeAccount(name, account, claims, { signer: operator });
}

function accountClaimsOf(jwt) {
  try {
    const claims = decode(jwt);
    if (claims.nats?.type !== 'account') throw new Error(`it is a ${claims.nats?.type} JWT`);
    return claims;
  } catch (error) {
    throw new BoardRefusal('bad-credential', `not an account's JWT: ${error.message}`);
  }
}
