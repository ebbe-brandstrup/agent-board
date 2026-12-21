import { answeringWhatIsPublished } from './support/values/nats/stub-connection.mjs';
import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { decode, encodeAccount, encodeUser } from '@nats-io/jwt';
import { createAccount, createOperator, createUser } from '@nats-io/nkeys';
import { BoardRefusal } from '../src/refusal.mjs';
import { TimeoutError } from '@nats-io/nats-core';
import { asSystem } from '../src/nats/installation.mjs';
import { revokedClaims, signedAccount } from '../src/nats/revocation.mjs';
import { timingOf } from '../src/timing.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const operator = createOperator();
const account = createAccount();
const signer = createAccount();
const operatorSeed = new TextDecoder().decode(operator.getSeed());
const NOW = msOfTime('2026-12-08T10:00:00.000Z');
const earlier = createUser().getPublicKey();
const accountJwt = await encodeAccount('BOARD', account, { signing_keys: [signer.getPublicKey()], limits: { conn: -1 }, revocations: { [earlier]: 1000 } }, { signer: operator });
const base64url = (bytes) => Buffer.from(bytes).toString('base64url');
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/** The issue time of a credential issued by a clock set to the last second of the year 9999, which no clock the board writes a time from is past. */
const ISSUED_LAST = msOfTime('9999-12-31T23:59:59.000Z') / 1000;

test("a revocation adds each user to the account's list for credentials issued at any time, keeping every other claim and earlier revocation", () => {
  const [user, another] = [createUser().getPublicKey(), createUser().getPublicKey()];
  const revised = revokedClaims(accountJwt, [user, another], NOW);
  assert.deepEqual([revised.name, revised.sub], ['BOARD', account.getPublicKey()]);
  const { [earlier]: kept, ...added } = revised.nats.revocations;
  assert.deepEqual([kept, Object.keys(added).sort()], [1000, [user, another].sort()]);
  for (const issuedAtOrBefore of Object.values(added)) assert.ok(Number.isSafeInteger(issuedAtOrBefore) && issuedAtOrBefore >= ISSUED_LAST, String(issuedAtOrBefore));
  assert.deepEqual([revised.nats.signing_keys, revised.nats.limits.conn], [[signer.getPublicKey()], -1]);
});

test("the revised account is signed by the operator, and a key that is not an operator's is refused", () => {
  const user = createUser().getPublicKey();
  const revised = revokedClaims(accountJwt, [user], NOW);
  const claims = decode(signedAccount(revised, operatorSeed));
  assert.deepEqual([claims.iss, claims.sub, claims.nats.type], [operator.getPublicKey(), account.getPublicKey(), 'account']);
  assert.ok(user in claims.nats.revocations);
  assert.throws(() => signedAccount(revised, new TextDecoder().decode(signer.getSeed())), refusedAs('bad-credential'));
});

test("a JWT that is not an account's, and text that is no JWT, are refused as bad-credential, as is an account's JWT altered under its signature", async () => {
  const userJwt = await encodeUser('run/critic', createUser(), account, {}, { signer });
  const [header, payload, signature] = accountJwt.split('.');
  const altered = [header, base64url(Buffer.from(payload, 'base64url').toString().replace('"BOARD"', '"OTHER"')), signature].join('.');
  for (const text of [userJwt, 'not a jwt', altered]) assert.throws(() => revokedClaims(text, [createUser().getPublicKey()], NOW), refusedAs('bad-credential'));
});

/** An account's JWT whose payload is `text`, in UTF-8 as the operator's tools and the server write it. */
function accountJwtOf(text) {
  const signed = `${base64url('{"typ":"JWT","alg":"ed25519-nkey"}')}.${base64url(text)}`;
  return `${signed}.${base64url(operator.sign(Buffer.from(signed)))}`;
}

const payloadOf = (jwt) => Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8');

/** An account as an operator's tool may write it, without the id signing gives: text beyond ASCII, limits past what a JavaScript number holds, and claims the board knows nothing of. */
const accountText = ({ issuedAt, revocations }) => `{"iat":${issuedAt},"iss":"${operator.getPublicKey()}","name":"Köln – 東京 🚲","sub":"${account.getPublicKey()}","aud":"NATS","unknownToTheBoard":{"größe":1.50,"list":["é",null,true]},"nats":{"description":"déscription","limits":{"subs":-1,"mem_storage":9223372036854775807,"conn":40},"signing_keys":["${signer.getPublicKey()}",{"kind":"user_scope","key":"${signer.getPublicKey()}","role":"rôle","template":{"subs":10}}],"imports":[{"name":"wétter","subject":"weather.>","type":"stream"}],"exports":[{"name":"наука","subject":"science.*","type":"service","service_latency":{"sampling":100,"results":"r"}}],"alsoUnknown":"żółć","revocations":${revocations},"type":"account","version":2}}`;

test('an account revoked from twice keeps every claim as it was written, those no one here knows among them, but for its revocations, its issue time and its id', () => {
  const [first, second] = ['UFIRST', 'USECOND'];
  const revoked = (jwt, user, at) => signedAccount(revokedClaims(jwt, [user], at * 1000), operatorSeed);
  const held = accountJwtOf(accountText({ issuedAt: 1000, revocations: '{"UEARLIER":7}' }));
  const revised = payloadOf(revoked(revoked(held, first, 2000), second, 3000));
  assert.equal(
    revised.replace(/,"jti":"[^"]+"\}$/, '}'),
    accountText({ issuedAt: 3000, revocations: `{"UEARLIER":7,"${first}":8640000000000,"${second}":8640000000000}` }),
  );
});

/** A system connection to a server that leaves the first ask unanswered, and answers the account's JWT. */
function systemConnection() {
  const asked = [];
  const options = [];
  const nc = {
    isClosed: () => false,
    closed: () => new Promise(() => {}),
    close: async () => {},
    request: async (subject) => {
      asked.push(subject);
      if (asked.length === 1) throw new TimeoutError();
      return { data: new TextEncoder().encode(accountJwt), string: () => accountJwt };
    },
  };
  return { transport: async (given) => { options.push(given); return answeringWhatIsPublished(nc); }, asked, options };
}

test('a system connection is limited by the connection lease, and its requests are asked again', async () => {
  const system = systemConnection();
  const config = { server: 'nats://stub' };
  const held = await asSystem(config, 'a system credential', async (nc) => (await nc.request('$SYS.REQ.ACCOUNT.A.CLAIMS.LOOKUP', '')).string(), timingOf({ connection: 9000 }, virtualClock()), { transport: system.transport });
  assert.deepEqual([held, system.asked.length], [accountJwt, 2]);
  const { timeout, pingInterval, maxPingOut, reconnect } = system.options[0];
  assert.deepEqual({ timeout, pingInterval, maxPingOut, reconnect }, { timeout: 9000, pingInterval: 3000, maxPingOut: 2, reconnect: false });
});

test('a request on a system connection that the server never answers is refused no-board once the connection lease has passed', async () => {
  const clock = boundedClock();
  const silent = { isClosed: () => false, closed: () => new Promise(() => {}), close: async () => {}, request: async () => { await clock.sleep(1000); throw new TimeoutError(); } };
  const asked = asSystem({ server: 'nats://stub' }, 'a system credential', (nc) => nc.request('$SYS.REQ.ACCOUNT.A.CLAIMS.LOOKUP', ''), timingOf({ connection: 9000 }, clock), { transport: async () => answeringWhatIsPublished(silent) });
  await assert.rejects(asked, (error) => error.code === 'no-board' && error.message.includes('unanswered for 9000 milliseconds'));
});

test("a revised account is issued later than the one it replaces, at the clock's second where that is later and a second after it where the clock is behind, with an id of its own", () => {
  const replaced = decode(accountJwt);
  const revisedAt = (second) => decode(signedAccount(revokedClaims(accountJwt, [earlier], second * 1000 + 999), operatorSeed));
  for (const [second, issued] of [[replaced.iat + 60, replaced.iat + 60], [replaced.iat, replaced.iat + 1], [replaced.iat - 60, replaced.iat + 1]]) assert.equal(revisedAt(second).iat, issued, String(second - replaced.iat));
  assert.notEqual(revisedAt(replaced.iat).jti, replaced.jti);
});
