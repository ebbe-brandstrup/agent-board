import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { placeOf } from '../src/receiver/place.mjs';

const PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const own = { session: 'conversation-a', harness: PROCESS };
const receiver = BoardId.parse('01JDQ0000000000000000R0001');
const servedBy = (session, more = {}) => ({ session, harness: PROCESS, receiver, ...more });
/** The place at the receiver's first look, and at a later one. */
const places = (serving, newest) => [true, false].map((starting) => placeOf({ serving, own, newest, starting }));

test('a receiver stands by while another conversation of its process serves, whether it is starting or not and whichever other one is the newest', () => {
  for (const newest of ['conversation-b', 'conversation-c']) {
    assert.deepEqual(places(servedBy('conversation-b'), newest), ['stands-by', 'stands-by'], newest);
    assert.deepEqual(places(servedBy('conversation-b', { receiver: undefined }), newest), ['stands-by', 'stands-by'], `${newest}, between two receivers`);
  }
});

test('where no conversation is said to be the newest, a receiver starting takes the place of another conversation of its process, and stands by once another took its own', () => {
  assert.deepEqual(places(servedBy('conversation-b'), undefined), ['takes', 'stands-by']);
});

test('a receiver takes the place of another conversation of its process where its own is the newest, and where the other has left', () => {
  assert.deepEqual(places(servedBy('conversation-b'), 'conversation-a'), ['takes', 'takes']);
  for (const newest of ['conversation-b', 'conversation-c', undefined]) assert.deepEqual(places(servedBy('conversation-b', { left: true }), newest), ['takes', 'takes'], String(newest));
});

test('a receiver starting takes the place of one of its own conversation, of another process or of none, and one of these armed later ends it', () => {
  const another = { ...PROCESS, pid: 4343 };
  for (const serving of [servedBy('conversation-a'), servedBy('conversation-b', { harness: another }), servedBy('conversation-b', { harness: undefined })]) {
    assert.deepEqual(places(serving, 'conversation-b'), ['takes', 'newer-receiver'], JSON.stringify(serving));
  }
  assert.deepEqual(places({ left: true }, undefined), ['takes', 'not-armed']);
});
