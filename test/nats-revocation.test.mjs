import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decode, encodeAccount, encodeUser } from '@nats-io/jwt';
import { createAccount, createOperator, createUser } from '@nats-io/nkeys';
import { BoardRefusal } from '../src/refusal.mjs';
import { revokedClaims, signedAccount } from '../src/nats/revocation.mjs';

const operator = createOperator();
const account = createAccount();
const signer = createAccount();
const earlier = createUser().getPublicKey();
const accountJwt = await encodeAccount('BOARD', account, { signing_keys: [signer.getPublicKey()], limits: { conn: -1 }, revocations: { [earlier]: 1000 } }, { signer: operator });
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("a revocation adds each user to the account's list at its time, keeping every other claim and earlier revocation", () => {
  const [user, another] = [createUser().getPublicKey(), createUser().getPublicKey()];
  const revised = revokedClaims(accountJwt, [user, another], new Date('2026-11-29T12:00:00Z'));
  const at = Date.parse('2026-11-29T12:00:00Z') / 1000;
  assert.deepEqual([revised.name, revised.account], ['BOARD', account.getPublicKey()]);
  assert.deepEqual(revised.claims.revocations, { [earlier]: 1000, [user]: at, [another]: at });
  assert.deepEqual([revised.claims.signing_keys, revised.claims.limits.conn], [[signer.getPublicKey()], -1]);
});

test("the revised account is signed by the operator, and a key that is not an operator's is refused", async () => {
  const user = createUser().getPublicKey();
  const revised = revokedClaims(accountJwt, [user], new Date());
  const claims = decode(await signedAccount(revised, new TextDecoder().decode(operator.getSeed())));
  assert.deepEqual([claims.iss, claims.sub, claims.nats.type], [operator.getPublicKey(), account.getPublicKey(), 'account']);
  assert.ok(user in claims.nats.revocations);
  await assert.rejects(signedAccount(revised, new TextDecoder().decode(signer.getSeed())), refusedAs('bad-credential'));
});

test("a JWT that is not an account's, and text that is no JWT, are refused as bad-credential", async () => {
  const userJwt = await encodeUser('run/critic', createUser(), account, {}, { signer });
  for (const text of [userJwt, 'not a jwt']) assert.throws(() => revokedClaims(text, [createUser().getPublicKey()], new Date()), refusedAs('bad-credential'));
});
