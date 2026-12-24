import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { byDeadline } from '../src/receiver/read-door.mjs';
import { virtualClock } from './support/values/clock.mjs';

const clock = virtualClock();

/** A promise a case settles itself, as a board answering late. */
function answeredLater() {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...settle };
}

test('work done by the deadline gives its value, and its failure before it is thrown', async () => {
  assert.deepEqual(await byDeadline(Promise.resolve(7), clock.now() + 1000, clock), { value: 7 });
  await assert.rejects(byDeadline(Promise.reject(new Error('refused')), clock.now() + 1000, clock), /refused/);
});

test('work given up on at the deadline that fails later ends nothing', async () => {
  const late = answeredLater();
  assert.deepEqual(await byDeadline(late.promise, clock.now() + 1000, clock), { late: true });
  late.reject(new Error('the connection closed long after'));
  await new Promise((resolve) => setImmediate(resolve));
});
