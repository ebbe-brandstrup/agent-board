import { decode } from '@nats-io/jwt';

/**
 * The claims of a NATS JWT whose signature is its issuer's, each as the JWT holds it.
 *
 * The library's `decode` checks the signature, and its claims are not used: it reads each byte of the
 * payload as a character, while the server and the operator's tools write UTF-8, so text beyond ASCII
 * comes out of it as other text. A number JavaScript cannot hold exactly is kept as it is written, as
 * `JSON.rawJSON` gives it, so claims written back with `JSON.stringify` are the claims that were read.
 *
 * @param {string} jwt
 * @returns {object}
 * @throws {Error} for text that is not a NATS JWT, or one not signed by the issuer it names
 */
export function claimsOf(jwt) {
  decode(jwt);
  const payload = Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8');
  return JSON.parse(payload, asWritten);
}

function asWritten(_key, value, { source }) {
  return typeof value === 'number' && !Number.isSafeInteger(value) ? JSON.rawJSON(source) : value;
}
