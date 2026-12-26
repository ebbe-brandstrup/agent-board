import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { caughtUp } from '../src/nats/stream-views.mjs';
import { boundedClock } from './support/values/clock.mjs';

/** A consumer whose server answers each info request with the next of `answers`, the last one ever after. */
const consumerAnswering = (answers) => ({
  consumers: { info: async () => (answers.length > 1 ? answers.shift() : answers[0]) },
});
const info = (pending, delivered) => ({ num_pending: pending, delivered: { consumer_seq: delivered } });

test('a view whose messages pending at its creation lapsed before delivery is caught up once the server holds nothing more for it', async () => {
  const jsm = consumerAnswering([info(5, 0), info(3, 2), info(0, 2)]);
  const clock = boundedClock();
  await caughtUp(jsm, 'S', 'v', () => 2, { clock });
  assert.equal(clock.slept.length, 2);
});

test('a view is not caught up while a message the server delivered has not arrived, and goes on asking on the clock until it has', async () => {
  const clock = boundedClock();
  let received = 2;
  const jsm = consumerAnswering([info(0, 3)]);
  const asking = jsm.consumers.info;
  let asked = 0;
  jsm.consumers.info = async (...args) => {
    asked += 1;
    if (asked > 100) assert.fail('asked again without end');
    if (clock.slept.length === 25) received = 3;
    return asking(...args);
  };
  await caughtUp(jsm, 'S', 'v', () => received, { clock });
  assert.equal(clock.slept.length, 25);
});
