import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { needsItsOwnReceiver } from '../src/receiver/own-receiver.mjs';

const THIS_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const ANOTHER_PROCESS = Object.freeze({ ...THIS_PROCESS, pid: 4343 });
const here = Object.freeze({ session: 'session-b', harness: THIS_PROCESS });
const presentFor = (session, harness = THIS_PROCESS) => ({ present: true, receiverAttached: true, session, harness });

test('a session needs its own receiver where its member is not present, however the record left it', () => {
  const absent = { present: false, receiverAttached: false };
  for (const presence of [absent, { ...presentFor('session-b'), ...absent }, { ...presentFor('session-a', ANOTHER_PROCESS), ...absent }]) {
    assert.equal(needsItsOwnReceiver(presence, here), true, JSON.stringify(presence));
  }
});

test('a session in a turn needs its own receiver where none is attached for it, and none where one is', () => {
  const inATurn = (receiverAttached) => ({ ...presentFor('session-b'), receiverAttached });
  assert.deepEqual([needsItsOwnReceiver(inATurn(false), here), needsItsOwnReceiver(inATurn(true), here)], [true, false]);
});

test('a session needs its own receiver where its member is present for another session of its own harness process, which that process left behind', () => {
  assert.equal(needsItsOwnReceiver(presentFor('session-a'), here), true);
});

test('a session does not take over a member present for a session of another harness process, with a receiver attached or in a turn with none, or of a process it cannot tell from its own', () => {
  const inATurnWithNoneAttached = { ...presentFor('session-a', ANOTHER_PROCESS), receiverAttached: false };
  for (const presence of [presentFor('session-a', ANOTHER_PROCESS), inATurnWithNoneAttached, { present: true, receiverAttached: true, session: 'session-a' }, { present: true, receiverAttached: true }]) {
    assert.equal(needsItsOwnReceiver(presence, here), false, JSON.stringify(presence));
  }
  assert.equal(needsItsOwnReceiver(presentFor('session-a'), { ...here, harness: undefined }), false, 'its own process unknown');
});
