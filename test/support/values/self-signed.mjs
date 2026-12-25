import { generateKeyPairSync, sign } from 'node:crypto';

/** The certificate's first and last moments, in DER's two-digit years: the last is the latest that form of a time holds. */
const [FROM, UNTIL] = ['200101000000Z', '491231235959Z'];

/** One value in DER: its tag, its length and its content. */
function der(tag, ...content) {
  const body = Buffer.concat(content);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const digits = body.length.toString(16);
  const length = Buffer.from(digits.padStart(digits.length + (digits.length % 2), '0'), 'hex');
  return Buffer.concat([Buffer.from([tag, 0x80 + length.length]), length, body]);
}

const sequence = (...content) => der(0x30, ...content);
const objectId = (hex) => der(0x06, Buffer.from(hex, 'hex'));
const octets = (...content) => der(0x04, ...content);
const utcTime = (text) => der(0x17, Buffer.from(text));
const pem = (what, body) => `-----BEGIN ${what}-----\n${body.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END ${what}-----\n`;

const ECDSA_WITH_SHA256 = sequence(objectId('2a8648ce3d040302'));
const COMMON_NAME = objectId('550403');
const SUBJECT_ALT_NAME = objectId('551d11');
const BASIC_CONSTRAINTS = objectId('551d13');
const TRUE = der(0x01, Buffer.from([0xff]));
const IP_ADDRESS = 0x87;

/**
 * A certificate for a server at 127.0.0.1 that signs itself, so it is its own authority, made here
 * so that a case needs no program to make one.
 *
 * @returns {{ cert: string, key: string }} each as PEM text
 */
export function selfSignedCertificate() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const name = sequence(der(0x31, sequence(COMMON_NAME, der(0x0c, Buffer.from('board test server')))));
  const extensions = sequence(
    sequence(SUBJECT_ALT_NAME, octets(sequence(der(IP_ADDRESS, Buffer.from([127, 0, 0, 1]))))),
    sequence(BASIC_CONSTRAINTS, TRUE, octets(sequence(TRUE))),
  );
  const signed = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    ECDSA_WITH_SHA256,
    name,
    sequence(utcTime(FROM), utcTime(UNTIL)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, extensions),
  );
  const signature = der(0x03, Buffer.from([0]), sign('sha256', signed, privateKey));
  return { cert: pem('CERTIFICATE', sequence(signed, ECDSA_WITH_SHA256, signature)), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}
