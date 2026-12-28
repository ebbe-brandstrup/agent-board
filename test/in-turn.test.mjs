import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { allInTurn } from './support/values/in-turn.mjs';

const failing = (message, closed) => async () => {
  closed.push(message);
  throw new Error(message);
};
const succeeding = (name, closed) => async () => {
  closed.push(name);
};

test('every step of a cleanup runs in turn after an earlier one throws, and the throw is still reported', async () => {
  const closed = [];
  await assert.rejects(allInTurn([failing('the sessions did not close', closed), succeeding('the board', closed)]), { message: 'the sessions did not close' });
  assert.deepEqual(closed, ['the sessions did not close', 'the board']);
});

test('where more than one step throws, every throw is reported, in the order the steps ran', async () => {
  const closed = [];
  const rejected = await allInTurn([failing('the sessions did not close', closed), failing('the board did not close', closed)]).then(() => undefined, (error) => error);
  assert.ok(rejected instanceof AggregateError, `expected an AggregateError, got ${rejected}`);
  assert.deepEqual(rejected.errors.map(({ message }) => message), ['the sessions did not close', 'the board did not close']);
});

test('steps that all succeed run in turn, each after the one before has ended', async () => {
  const closed = [];
  const slow = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    closed.push('first');
  };
  await allInTurn([slow, succeeding('second', closed)]);
  assert.deepEqual(closed, ['first', 'second']);
});
