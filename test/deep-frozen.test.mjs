import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { deepFrozen } from '../src/deep-frozen.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';

/** Every object and array `value` holds, itself included. */
const everyObjectIn = (value) => (value === null || typeof value !== 'object' ? [] : [value, ...Object.values(value).flatMap(everyObjectIn)]);

test('a deep-frozen copy is frozen through every object and array it holds, and equals what it was made from, which stays as it was', () => {
  const given = { a: { b: [1, { c: 'd' }] }, e: null, f: Infinity };
  const frozen = deepFrozen(given);
  assert.deepEqual(frozen, given);
  assert.ok(everyObjectIn(frozen).every(Object.isFrozen));
  assert.equal(Object.isFrozen(given.a), false);
});

test('every harness row is frozen through every value it holds, so no door changes what another reads', () => {
  for (const [name, row] of Object.entries(HARNESS_ROWS)) assert.ok(everyObjectIn(row).every(Object.isFrozen), name);
});
