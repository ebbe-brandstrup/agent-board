import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { forwarderAskDue, forwarderRecord, hasLiveForwarder, isLive, leaseSlice, releasedRecord } from '../src/forwarder/liveness.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const NOW = msOfTime('2026-11-27T10:00:00.000Z');
const LEASE_MS = 2000;
/** A record written by `holder` at `writtenAt`, live for `LEASE_MS` after it. */
const recordOf = (holder, writtenAt) => forwarderRecord(holder, writtenAt, LEASE_MS, '7');

test('a board with no forwarder records has no live forwarder', () => {
  assert.equal(hasLiveForwarder([], NOW), false);
});

test('a lease is live until its expiry, and lapsed from it on', () => {
  const lease = recordOf('holder', NOW - 1000);
  assert.deepEqual([isLive(lease, NOW), isLive(lease, NOW + 999), isLive(lease, NOW + 1000), isLive(undefined, NOW)], [true, true, false, false]);
});

test('a released lease is lapsed from the moment of its release, and still names its holder and process', () => {
  const released = releasedRecord(recordOf('holder', NOW - 1000), NOW);
  assert.deepEqual([isLive(released, NOW), released.holder, released.pid], [false, 'holder', '7']);
});

test('a wait that needs a forwarder asks for one at once, and then once each slice of the forwarder lease', () => {
  const slice = leaseSlice(LEASE_MS);
  const due = (askedAt, now) => forwarderAskDue({ askedAt, now, every: slice });
  assert.deepEqual([due(undefined, NOW), due(NOW, NOW), due(NOW, NOW + slice - 1), due(NOW, NOW + slice), due(NOW, NOW + 3 * slice)], [true, false, false, true, true]);
});
