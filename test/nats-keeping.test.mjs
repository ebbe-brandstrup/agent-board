import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { issuedCredential } from '../src/nats/keeping.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const badCredential = (why) => (error) => error instanceof BoardRefusal && error.code === 'bad-credential' && why.test(error.message);

test('K1: a keeper takes the credential of an answer of this version, one with a field nobody knows included', () => {
  assert.equal(issuedCredential('{ "version": 1, "member": "run/critic", "credential": "the secret" }\n'), 'the secret');
  assert.equal(issuedCredential('{ "version": 1, "member": "run/critic", "credential": "the secret", "expires": "never" }'), 'the secret');
});

test('K2: a keeper refuses an answer of another version, and one with none, saying to issue the credential again', () => {
  for (const version of ['"version": 2, ', '"version": "1", ', '']) {
    assert.throws(() => issuedCredential(`{ ${version}"member": "run/critic", "credential": "the secret" }`), badCredential(/^this is not an answer of `board issue` that this build reads: issue the credential again with `board issue`$/), version);
  }
});

test('K3: a keeper refuses a refusal of `board issue`, and an answer without its member or its credential, as no credential', () => {
  assert.throws(() => issuedCredential('{ "version": 1, "refused": "not-granted", "why": "the grants do not define it" }'), badCredential(/^`board issue` refused: the grants do not define it$/));
  assert.throws(() => issuedCredential('{ "version": 1, "member": "run/critic" }'), badCredential(/needs credential/));
});

test('a keeper refuses input that is not JSON as no credential', () => {
  assert.throws(() => issuedCredential('the secret'), badCredential(/the one JSON value `board issue` prints/));
});
