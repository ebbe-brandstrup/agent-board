import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { untilSettledOrDeadline } from '../src/deadline.mjs';
import { virtualClock } from './support/values/clock.mjs';

const never = new Promise(() => {});

test('work that has not settled by the deadline is waited for until the deadline on the clock, and no longer', async () => {
  const clock = virtualClock();
  const deadline = clock.now() + 700;
  await untilSettledOrDeadline(never, deadline, clock);
  assert.equal(clock.now(), deadline);
});

test('work that settles first ends the wait then, with its rejection where it fails', async () => {
  const clock = virtualClock();
  const start = clock.now();
  await untilSettledOrDeadline(Promise.resolve('done'), start + 700, clock);
  assert.equal(clock.now(), start);
  const failed = new Error('the work failed');
  await assert.rejects(untilSettledOrDeadline(Promise.reject(failed), start + 700, clock), failed);
});

test('a deadline already passed ends the wait at once, and with no deadline the work is waited for to its end', async () => {
  const clock = virtualClock();
  const start = clock.now();
  await untilSettledOrDeadline(never, start - 5, clock);
  assert.equal(clock.now(), start);
  let finish;
  const work = new Promise((resolve) => { finish = resolve; });
  let ended = false;
  const waiting = untilSettledOrDeadline(work, Infinity, clock).then(() => { ended = true; });
  await clock.sleep(10_000);
  assert.equal(ended, false);
  finish();
  await waiting;
});

test('the wait answers what the work settled to where it settled first, and nothing where the deadline came first', async () => {
  const clock = virtualClock();
  assert.equal(await untilSettledOrDeadline(Promise.resolve('done'), clock.now() + 700, clock), 'done');
  assert.equal(await untilSettledOrDeadline(never, clock.now() + 700, clock), undefined);
  assert.equal(await untilSettledOrDeadline(Promise.resolve('done'), Infinity, clock), 'done');
});
