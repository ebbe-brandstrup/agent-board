import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isQuietPass, waitsOnTheForwarder } from '../src/forwarder/quiet.mjs';

const AT = '2026-12-21T10:00:00.000Z';
const DELIVERED = { at: AT, facts: { delivered: AT } };
const READ = { at: AT, facts: { delivered: AT, read: '2026-12-21T10:00:01.000Z' } };
const UNDELIVERABLE = { at: AT, facts: { delivered: AT, undeliverable: { state: 'deaf' } } };
const DELIVERY_UNREAD = { at: undefined, facts: {} };

test('a pass that took no request and follows no message is quiet', () => {
  assert.equal(isQuietPass({ taken: 0, followed: [] }), true);
});

test('a pass that took a request is not quiet, whatever the messages it follows hold', () => {
  assert.equal(isQuietPass({ taken: 1, followed: [] }), false);
  assert.equal(isQuietPass({ taken: 1, followed: [READ] }), false);
});

test('A25 a pass that took no request is not quiet while a message it follows has neither a read nor an undeliverable fact', () => {
  assert.equal(isQuietPass({ taken: 0, followed: [DELIVERED] }), false);
  assert.equal(isQuietPass({ taken: 0, followed: [READ, DELIVERED, UNDELIVERABLE] }), false);
});

test('a pass that took no request is quiet once every message it follows has its outcome, a read or an undeliverable fact', () => {
  assert.equal(isQuietPass({ taken: 0, followed: [READ, UNDELIVERABLE] }), true);
});

test('a followed message waits on the forwarder only once its delivery was read and while it has no outcome', () => {
  assert.deepEqual([DELIVERED, READ, UNDELIVERABLE, DELIVERY_UNREAD].map(waitsOnTheForwarder), [true, false, false, false]);
});

test('a pass that took no request is quiet where the only message without an outcome is one whose delivery cannot be read', () => {
  assert.equal(isQuietPass({ taken: 0, followed: [READ, DELIVERY_UNREAD] }), true);
});
