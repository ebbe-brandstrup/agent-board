import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { acknowledgeRequest, ASKS, MAX_REQUEST_BYTES, postRequest, readRequest, serialiseRequest, parseRequest, requestFileName, parseRequestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { longestMemberId, MemberId } from '../src/member-id.mjs';
import { MAX_TEXT_BYTES } from '../src/text-limit.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const critic = MemberId.parse('run/critic');
const parent = BoardId.parse('01ARYZ6S41TSV4RRFFQ69G5FAV');

test('a post request reads back with its recipient, text and parent', () => {
  const parsed = parseRequest(serialiseRequest(postRequest({ to: critic, text: 'ready', replyTo: parent })));
  assert.equal(parsed.kind, 'post');
  assert.ok(parsed.to.equals(critic));
  assert.equal(parsed.text, 'ready');
  assert.ok(parsed.replyTo.equals(parent));
});

test('a read request carries nothing but its kind, since its file names the message', () => {
  assert.deepEqual(parseRequest(serialiseRequest(readRequest())), { kind: 'read' });
  assert.throws(() => parseRequest(JSON.stringify({ kind: 'read', about: parent.toString() })), refusedAs('bad-record'));
});

test('an acknowledgement request carries nothing but its kind, since its file names the message', () => {
  assert.deepEqual(parseRequest(serialiseRequest(acknowledgeRequest())), { kind: 'acknowledge' });
  assert.throws(() => parseRequest(JSON.stringify({ kind: 'acknowledge', about: parent.toString() })), refusedAs('bad-record'));
});

test("a post request's parent is a message id: text that is not one is refused as bad-record", () => {
  assert.throws(() => parseRequest(JSON.stringify({ kind: 'post', to: 'run/critic', text: 'x', replyTo: 'm1' })), refusedAs('bad-record'));
  assert.throws(() => postRequest({ to: critic, text: 'x', replyTo: parent.toString() }), refusedAs('bad-record'));
});

test('a request names no sender, so one claiming a sender is refused as bad-record', () => {
  const claimed = JSON.stringify({ kind: 'post', from: 'run/builder', to: 'run/critic', text: 'x' });
  assert.throws(() => parseRequest(claimed), refusedAs('bad-record'));
});

for (const [name, text] of [
  ['text that is not JSON', 'post it'],
  ['an unknown kind', JSON.stringify({ kind: 'shout', to: 'run/critic', text: 'x' })],
  ['a post without text', JSON.stringify({ kind: 'post', to: 'run/critic' })],
]) {
  test(`${name} is refused as bad-record`, () => {
    assert.throws(() => parseRequest(text), refusedAs('bad-record'));
  });
}

test('a post request to a malformed member id is refused as bad-member', () => {
  assert.throws(() => parseRequest(JSON.stringify({ kind: 'post', to: 'run.critic', text: 'x' })), refusedAs('bad-member'));
});

test('a post request whose text is over the limit is refused as too-large on both sides', () => {
  const text = 'a'.repeat(1024 * 1024 + 1);
  assert.throws(() => postRequest({ to: critic, text }), refusedAs('too-large'));
  assert.throws(() => parseRequest(JSON.stringify({ kind: 'post', to: 'run/critic', text })), refusedAs('too-large'));
});

test('a post request takes its recipient as a member id value only', () => {
  assert.throws(() => postRequest({ to: 'run/critic', text: 'x' }), refusedAs('bad-member'));
});

const message = BoardId.parse('01JDQ0000000000000000000P1');
const attempt = BoardId.parse('01JDQ0000000000000000000A1');

test('a post request is named for its post', () => {
  const name = requestFileName({ message });
  assert.equal(name, '01JDQ0000000000000000000P1.json');
  const asked = parseRequestFileName(name);
  assert.deepEqual([asked.message.toString(), asked.fact, asked.attempt], [message.toString(), undefined, undefined]);
});

test('a read request is named for its message, the fact read and an attempt of its own', () => {
  const name = requestFileName({ message, fact: 'read', attempt });
  assert.equal(name, '01JDQ0000000000000000000P1.read.01JDQ0000000000000000000A1.json');
  const asked = parseRequestFileName(name);
  assert.deepEqual([asked.message.toString(), asked.fact, asked.attempt.toString()], [message.toString(), 'read', attempt.toString()]);
});

test("an acknowledgement request is named for its message, the fact acknowledged and an attempt of its own", () => {
  const name = requestFileName({ message, fact: ASKS.acknowledge, attempt });
  assert.equal(name, '01JDQ0000000000000000000P1.acknowledged.01JDQ0000000000000000000A1.json');
  const asked = parseRequestFileName(name);
  assert.deepEqual([asked.message.toString(), asked.fact, asked.attempt.toString()], [message.toString(), 'acknowledged', attempt.toString()]);
});

test('two attempts at one read have names of their own', () => {
  const again = BoardId.parse('01JDQ0000000000000000000A2');
  assert.notEqual(requestFileName({ message, fact: 'read', attempt }), requestFileName({ message, fact: 'read', attempt: again }));
});

for (const name of [
  '01JDQ0000000000000000000P1',
  '01JDQ0000000000000000000P1.read.json',
  '01JDQ0000000000000000000P1.read.notanid.json',
  '01JDQ0000000000000000000P1.01JDQ0000000000000000000A1.json',
  '01JDQ0000000000000000000P1.READ.01JDQ0000000000000000000A1.json',
  '01JDQ0000000000000000000P1.read.01JDQ0000000000000000000A1.x.json',
  'notes.json',
]) {
  test(`an outbox file named neither for a post nor for an attempt at a fact is refused as bad-record: ${name}`, () => {
    assert.throws(() => parseRequestFileName(name), refusedAs('bad-record'));
  });
}

test('the largest post request a member can write, to the longest member id, fits in the most bytes a request file holds', () => {
  const worst = serialiseRequest(postRequest({ to: longestMemberId(), text: '\u0001'.repeat(MAX_TEXT_BYTES), replyTo: parent }));
  assert.ok(Buffer.byteLength(worst) <= MAX_REQUEST_BYTES, `${Buffer.byteLength(worst)} bytes`);
});

for (const [what, text] of [
  ['text that is not JSON', 'sk-live-0123456789 a secret'],
  ['a kind no request has', JSON.stringify({ kind: 'sk-live-0123456789' })],
  ['a field no request has', JSON.stringify({ kind: 'read', 'sk-live-0123456789': 'a secret' })],
  ['a recipient that is not a member id', JSON.stringify({ kind: 'post', to: 'sk-live 0123456789', text: 'a secret' })],
]) {
  test(`an outbox request's refusal names what is wrong with ${what}, and quotes nothing the file holds`, () => {
    assert.throws(() => parseRequest(text), (error) => error instanceof BoardRefusal && !/sk-live|secret/.test(error.message) && error.message.length > 0);
  });
}
