import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { timersOf } from '../src/system-clock.mjs';
import { virtualClock } from './support/values/clock.mjs';

test('a sleep moves the time on by its length, and an hour of sleeping takes no time', async () => {
  const clock = virtualClock(1000);
  await clock.sleep(250);
  assert.equal(clock.now(), 1250);
  for (let slept = 0; slept < 3_600_000; slept += 1000) await clock.sleep(1000);
  assert.equal(clock.now(), 1250 + 3_600_000);
});

test('a sleep lets the work already queued run before the time moves on', async () => {
  const clock = virtualClock(0);
  const seen = [];
  setImmediate(() => seen.push(clock.now()));
  await clock.sleep(500);
  assert.deepEqual(seen, [0]);
});

test('a sleep whose signal aborts rejects with an abort and leaves the time as it was', async () => {
  const clock = virtualClock(0);
  const stop = new AbortController();
  const sleeping = clock.sleep(500, { signal: stop.signal });
  stop.abort();
  await assert.rejects(sleeping, (error) => error.name === 'AbortError');
  assert.equal(clock.now(), 0);
  await assert.rejects(clock.sleep(1, { signal: stop.signal }), (error) => error.name === 'AbortError');
});

test('advance moves the time on, and the lengths slept are kept in order', async () => {
  const clock = virtualClock(10);
  clock.advance(5);
  await clock.sleep(7);
  await clock.sleep(3);
  assert.deepEqual([clock.now(), clock.slept], [25, [7, 3]]);
});

test('a sleep longer than one timer can wait is waited in several, none longer than a timer holds, that add up to it', () => {
  const LONGEST = 2 ** 31 - 1;
  assert.deepEqual([[...timersOf(20)], [...timersOf(LONGEST)], [...timersOf(2 * LONGEST + 5)]], [[20], [LONGEST], [LONGEST, LONGEST, 5]]);
});
