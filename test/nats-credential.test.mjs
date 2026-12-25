import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { decode } from '@nats-io/jwt';
import { createAccount, createUser, fromSeed } from '@nats-io/nkeys';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { credentialFrom, mintCredential, refusalOfAnIssued } from '../src/nats/credential.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const grants = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'], read: ['run/builder'] } } });
const [builder, critic, stranger] = ['run/builder', 'run/critic', 'run/stranger'].map((id) => MemberId.parse(id));
const account = createAccount();
const signer = createAccount();
const issuer = { account: account.getPublicKey(), signingSeed: new TextDecoder().decode(signer.getSeed()) };
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("a member's credential is its member id's user, signed by the account's signing key, with its grants as permissions, and its length is its JWT's", async () => {
  const minted = await mintCredential({ ...issuer, grants, member: critic });
  const credential = await credentialFrom(minted.credential, { account: issuer.account });
  const claims = decode(credential.jwt);
  assert.deepEqual([claims.name, claims.iss, claims.nats.issuer_account, claims.sub, minted.user], ['run/critic', signer.getPublicKey(), account.getPublicKey(), credential.user.getPublicKey(), credential.user.getPublicKey()]);
  assert.ok(claims.nats.pub.allow.includes(SUBJECTS.request(MemberId.parse('run/critic'), 0)));
  assert.equal(credential.member.toString(), 'run/critic');
  assert.equal(minted.bytes, credential.jwt.length);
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
  const many = Array.from({ length: 1400 }, (_, index) => `run/member-${index}`);
  const wide = grantsFrom({ members: { 'run/reader': { read: many, address: many }, ...Object.fromEntries(many.map((id) => [id, { address: ['run/reader'] }])) } });
  await assert.rejects(mintCredential({ ...issuer, grants: wide, member: MemberId.parse('run/reader') }), refusedAs('too-large'));
});

test('A63 a credential the server did not take is refused with its length and the setting that bounds it', () => {
  const seen = new BoardRefusal('no-board', 'the NATS board at tls://board.example cannot be reached: read ECONNRESET');
  const refusal = refusalOfAnIssued(seen, { member: critic, bytes: 100_000 });
  assert.ok(refusal instanceof BoardRefusal);
  assert.equal(refusal.code, 'no-board');
  assert.ok(refusal.message.includes('run/critic') && refusal.message.includes('100000 bytes') && refusal.message.includes(seen.message), refusal.message);
  assert.match(refusal.message, /if the server's `max_control_line` is under 104096, raise it to at least that \(1048576 is the most any credential needs\) and reload/);
  assert.match(refusal.message, /if what was seen says the login took too long, raise the timeout in the server's `authorization` settings/);
});

test('a refusal of an issued credential for any other cause is given back as it is', () => {
  for (const error of [new BoardRefusal('not-granted', "the board's server refused the credential"), new TypeError('a fault of the code')]) {
    assert.equal(refusalOfAnIssued(error, { member: critic, bytes: 100_000 }), error);
  }
});
