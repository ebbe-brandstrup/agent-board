import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { decode, encodeAccount, encodeUser } from '@nats-io/jwt';
import { createAccount, createOperator, createUser } from '@nats-io/nkeys';
import { BoardRefusal } from '../src/refusal.mjs';
import { TimeoutError } from '@nats-io/nats-core';
import { MemberId } from '../src/member-id.mjs';
import { revoke } from '../src/nats/installation.mjs';
import { revokedClaims, signedAccount } from '../src/nats/revocation.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { dateAt, msOfTime } from '../src/time-forms.mjs';

const operator = createOperator();
const account = createAccount();
const signer = createAccount();
const earlier = createUser().getPublicKey();
const accountJwt = await encodeAccount('BOARD', account, { signing_keys: [signer.getPublicKey()], limits: { conn: -1 }, revocations: { [earlier]: 1000 } }, { signer: operator });
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const REVOKED_AT = msOfTime('2026-11-29T12:00:00Z');

test("a revocation adds each user to the account's list at its time, keeping every other claim and earlier revocation", () => {
  const [user, another] = [createUser().getPublicKey(), createUser().getPublicKey()];
  const revised = revokedClaims(accountJwt, [user, another], dateAt(REVOKED_AT));
  const at = REVOKED_AT / 1000;
  assert.deepEqual([revised.name, revised.account], ['BOARD', account.getPublicKey()]);
  assert.deepEqual(revised.claims.revocations, { [earlier]: 1000, [user]: at, [another]: at });
  assert.deepEqual([revised.claims.signing_keys, revised.claims.limits.conn], [[signer.getPublicKey()], -1]);
});

test("the revised account is signed by the operator, and a key that is not an operator's is refused", async () => {
  const user = createUser().getPublicKey();
  const revised = revokedClaims(accountJwt, [user], dateAt(REVOKED_AT));
  const claims = decode(await signedAccount(revised, new TextDecoder().decode(operator.getSeed())));
  assert.deepEqual([claims.iss, claims.sub, claims.nats.type], [operator.getPublicKey(), account.getPublicKey(), 'account']);
  assert.ok(user in claims.nats.revocations);
  await assert.rejects(signedAccount(revised, new TextDecoder().decode(signer.getSeed())), refusedAs('bad-credential'));
});

test("a JWT that is not an account's, and text that is no JWT, are refused as bad-credential", async () => {
  const userJwt = await encodeUser('run/critic', createUser(), account, {}, { signer });
  for (const text of [userJwt, 'not a jwt']) assert.throws(() => revokedClaims(text, [createUser().getPublicKey()], dateAt(REVOKED_AT)), refusedAs('bad-credential'));
});

/** A system connection to a server that leaves the first ask of each request unanswered, and answers the account's JWT and takes its revision. */
function systemConnection() {
  const asked = [];
  const revised = [];
  const options = [];
  const nc = {
    isClosed: () => false,
    closed: () => new Promise(() => {}),
    close: async () => {},
    request: async (subject, data) => {
      asked.push(subject);
      if (asked.length === 1) throw new TimeoutError();
      if (subject.endsWith('CLAIMS.LOOKUP')) return { string: () => accountJwt };
      revised.push(data);
      return { json: () => ({}) };
    },
  };
  return { transport: async (given) => { options.push(given); return nc; }, asked, revised, options };
}

test('a revocation revokes at the time on its clock, over a system connection limited by the connection lease whose requests are asked again', async () => {
  const user = createUser().getPublicKey();
  const system = systemConnection();
  const clock = virtualClock(msOfTime('2026-12-08T10:00:00Z'));
  const input = JSON.stringify({ signingKey: 'unused', operatorKey: new TextDecoder().decode(operator.getSeed()), system: 'a system credential' });
  const config = { server: 'nats://stub', issuer: account.getPublicKey() };
  const result = await revoke(config, { member: MemberId.parse('run/critic'), input }, timingOf({ connection: 9000 }, clock), { transport: system.transport, usersOf: async () => [user] });
  assert.deepEqual(result, { revoked: 'run/critic', users: [user] });
  assert.equal(decode(system.revised[0]).nats.revocations[user], msOfTime('2026-12-08T10:00:00Z') / 1000);
  assert.deepEqual(system.asked.length, 3);
  const { timeout, pingInterval, maxPingOut, reconnect } = system.options[0];
  assert.deepEqual({ timeout, pingInterval, maxPingOut, reconnect }, { timeout: 9000, pingInterval: 3000, maxPingOut: 2, reconnect: false });
});
