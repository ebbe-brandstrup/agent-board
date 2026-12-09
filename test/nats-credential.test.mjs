import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { decode } from '@nats-io/jwt';
import { createAccount, createUser, fromSeed } from '@nats-io/nkeys';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { credentialFrom, mintCredential } from '../src/nats/credential.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const grants = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], read: ['run/builder'] } } });
const [builder, critic, stranger] = ['run/builder', 'run/critic', 'run/stranger'].map((id) => MemberId.parse(id));
const account = createAccount();
const signer = createAccount();
const issuer = { account: account.getPublicKey(), signingSeed: new TextDecoder().decode(signer.getSeed()) };
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("a member's credential is its member id's user, signed by the account's signing key, with its grants as permissions", async () => {
  const before = Math.floor(Date.now() / 1000);
  const minted = await mintCredential({ ...issuer, grants, member: critic });
  const credential = await credentialFrom(minted.credential, { account: issuer.account });
  const claims = decode(credential.jwt);
  assert.deepEqual([claims.name, claims.iss, claims.nats.issuer_account, claims.sub, minted.user], ['run/critic', signer.getPublicKey(), account.getPublicKey(), credential.user.getPublicKey(), credential.user.getPublicKey()]);
  assert.ok(claims.iat >= before && claims.iat <= Math.ceil(Date.now() / 1000), String(claims.iat));
  assert.ok(claims.nats.pub.allow.includes(SUBJECTS.request(MemberId.parse('run/critic'), 0)));
  assert.equal(credential.member.toString(), 'run/critic');
});

test("each mint gives the member a user key of its own, so one credential is revoked without the others", async () => {
  const [first, again, other] = [await mintCredential({ ...issuer, grants, member: critic }), await mintCredential({ ...issuer, grants, member: critic }), await mintCredential({ ...issuer, grants, member: builder })];
  assert.equal(new Set([first.user, again.user, other.user]).size, 3);
  assert.ok(fromSeed((await credentialFrom(first.credential, issuer)).user.getSeed()).getPublicKey().startsWith('U'));
});

test('a member the grants do not define is refused as not-granted, and a signing key that is not an account key as bad-credential', async () => {
  await assert.rejects(mintCredential({ ...issuer, grants, member: stranger }), refusedAs('not-granted'));
  await assert.rejects(mintCredential({ ...issuer, signingSeed: new TextDecoder().decode(createUser().getSeed()), grants, member: critic }), refusedAs('bad-credential'));
});

test("a credential is taken only whole, and only from the configured account", async () => {
  const { credential: text } = await mintCredential({ ...issuer, grants, member: critic });
  await assert.rejects(credentialFrom(text, { account: createAccount().getPublicKey() }), refusedAs('bad-credential'));
  await assert.rejects(credentialFrom('not a credential', { account: issuer.account }), refusedAs('bad-credential'));
  await assert.rejects(credentialFrom(text.replace(/SU[A-Z2-7]+/, 'SUA'), { account: issuer.account }), refusedAs('bad-credential'));
});

test("a credential longer than a server's protocol line must take is refused as too-large, so it is never issued to be refused at connection", async () => {
  const many = Array.from({ length: 600 }, (_, index) => `run/member-${index}`);
  const wide = grantsFrom({ members: { 'run/reader': { read: many, address: many }, ...Object.fromEntries(many.map((id) => [id, { address: ['run/reader'] }])) } });
  await assert.rejects(mintCredential({ ...issuer, grants: wide, member: MemberId.parse('run/reader') }), refusedAs('too-large'));
});
