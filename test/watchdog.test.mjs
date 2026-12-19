import assert from 'node:assert/strict';
import { describe, test } from './support/values/watchdog.mjs';

describe('the watchdog', () => {
  test('a case that sets a timeout of its own is refused', () => {
    assert.throws(() => test('a case with its own limit', { timeout: 1 }, () => {}), /does not set a `timeout` of its own/);
  });
});
