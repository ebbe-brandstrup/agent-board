import { createHash } from 'node:crypto';
import { Algorithms } from '@nats-io/jwt';
import { fromSeed } from '@nats-io/nkeys';
import { BoardRefusal } from '../refusal.mjs';
import { claimsOf } from './jwt-claims.mjs';

/**
 * The latest second a JavaScript `Date` holds, in the seconds since the epoch a credential's issue
 * time is written in. Every credential the board mints is stamped from such a clock, so none is
 * issued later.
 */
const ANY_ISSUE_TIME = 8_640_000_000_000;

/**
 * The account's claims with users added to its revocation list, as the JWT that replaces the one the
 * server holds. The server refuses a listed user's credentials issued at or before the time the list
 * gives for it, so each is listed at the latest issue time there is (`ANY_ISSUE_TIME`): a credential
 * is refused whatever the clocks of its issuer, of whoever revokes it and of the server show. Nothing
 * is lost by it, since each credential is minted with a user key of its own (`mintUser`) and a
 * revoked key is never issued again. Every other claim, and every earlier revocation, is kept.
 *
 * It is issued later than the JWT it replaces, a second later where the clock is not past that one:
 * of two JWTs of an account, the servers of a cluster keep the later issued when one that was away
 * comes back.
 *
 * @param {string} accountJwt the account's JWT as the server holds it
 * @param {string[]} users the public keys of the users to revoke
 * @param {number} now milliseconds since the epoch
 * @returns {object} the revised claims, to be signed (`signedAccount`)
 * @throws {BoardRefusal} `bad-credential` for text that is not an account's JWT
 */
export function revokedClaims(accountJwt, users, now) {
  const claims = accountClaimsOf(accountJwt);
  const revocations = { ...(claims.nats.revocations ?? {}), ...Object.fromEntries(users.map((user) => [user, ANY_ISSUE_TIME])) };
  return { ...claims, iat: Math.max(Math.floor(now / 1000), claims.iat + 1), nats: { ...claims.nats, revocations } };
}

/**
 * Signs the account's revised claims with the operator's key, as the server takes an account's JWT.
 * The claims keep their issue time, which the JWT library would replace with the machine's.
 *
 * @param {object} claims as `revokedClaims` gives them
 * @param {string} operatorSeed the seed of the operator's key, or of one of its signing keys
 * @returns {string} the account's new JWT, with an id of its own
 * @throws {BoardRefusal} `bad-credential` for a seed that is not an operator's
 */
export function signedAccount({ jti: _replaced, ...claims }, operatorSeed) {
  const operator = operatorKey(operatorSeed);
  const issued = { ...claims, iss: operator.getPublicKey() };
  const jti = createHash('sha512').update(JSON.stringify(issued)).digest('base64');
  const signed = `${base64url({ typ: 'JWT', alg: Algorithms.v2 })}.${base64url({ ...issued, jti })}`;
  return `${signed}.${Buffer.from(operator.sign(new TextEncoder().encode(signed))).toString('base64url')}`;
}

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function operatorKey(seed) {
  let operator;
  try {
    operator = fromSeed(new TextEncoder().encode(seed));
  } catch (error) {
    throw new BoardRefusal('bad-credential', `the operator key is not a key's seed: ${error.message}`);
  }
  if (!operator.getPublicKey().startsWith('O')) throw new BoardRefusal('bad-credential', 'the operator key is not an operator\'s key');
  return operator;
}

function accountClaimsOf(jwt) {
  try {
    const claims = claimsOf(jwt);
    if (claims.nats?.type !== 'account') throw new Error(`it is a ${claims.nats?.type} JWT`);
    return claims;
  } catch (error) {
    throw new BoardRefusal('bad-credential', `not an account's JWT: ${error.message}`);
  }
}
