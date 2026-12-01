import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caughtUp } from '../src/nats/board-client.mjs';

/** A consumer whose server answers each info request with the next of `answers`, the last one ever after. */
const consumerAnswering = (answers) => ({
  consumers: { info: async () => (answers.length > 1 ? answers.shift() : answers[0]) },
});
const info = (pending, delivered) => ({ num_pending: pending, delivered: { consumer_seq: delivered } });

test('a view whose messages pending at its creation lapsed before delivery is caught up once the server holds nothing more for it', async () => {
  const jsm = consumerAnswering([info(5, 0), info(3, 2), info(0, 2)]);
  const settled = await Promise.race([caughtUp(jsm, 'S', 'v', () => 2).then(() => 'caught up'), new Promise((resolve) => setTimeout(resolve, 1000, 'waiting'))]);
  assert.equal(settled, 'caught up');
});

test('a view is not caught up while a message the server delivered has not arrived', async () => {
  let received = 2;
  const catching = caughtUp(consumerAnswering([info(0, 3)]), 'S', 'v', () => received);
  const settled = await Promise.race([catching.then(() => 'caught up'), new Promise((resolve) => setTimeout(resolve, 300, 'waiting'))]);
  received = 3;
  await catching;
  assert.equal(settled, 'waiting');
});
