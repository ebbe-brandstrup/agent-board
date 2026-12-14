import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MAX_TEXT_BYTES, requireWithinLimit } from '../src/text-limit.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const tooLarge = (error) => error instanceof BoardRefusal && error.code === 'too-large';

test('the limit on a message text is 1 MiB', () => {
  assert.equal(MAX_TEXT_BYTES, 1024 * 1024);
});

test('a text of exactly 1 MiB is within the limit and one byte more is refused as too-large', () => {
  const text = 'a'.repeat(1024 * 1024);
  assert.equal(requireWithinLimit(text), text);
  assert.throws(() => requireWithinLimit(`${text}a`), tooLarge);
});

test('the limit counts UTF-8 bytes, not characters', () => {
  const twoByteCharacters = 'é'.repeat(512 * 1024);
  assert.equal(requireWithinLimit(twoByteCharacters), twoByteCharacters);
  assert.throws(() => requireWithinLimit(`${twoByteCharacters}a`), tooLarge);
});
