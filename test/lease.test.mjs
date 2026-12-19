import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isLive, leaseUntil } from '../src/lease.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

test('a lease is live strictly before its time and not at it, as the clock moves on', async () => {
  const clock = virtualClock();
  const until = leaseUntil(clock.now(), 1000);
  assert.equal(isLive(until, clock.now()), true);
  await clock.sleep(999);
  assert.equal(isLive(until, clock.now()), true);
  await clock.sleep(1);
  assert.equal(isLive(until, clock.now()), false);
});

test('a lease that was never written is not live, and its time is written as an ISO time', () => {
  assert.equal(isLive(undefined, 0), false);
  assert.equal(leaseUntil(msOfTime('2026-11-27T10:00:00.000Z'), 2500), '2026-11-27T10:00:02.500Z');
});
