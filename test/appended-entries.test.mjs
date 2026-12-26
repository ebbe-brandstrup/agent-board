import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { entrySplitter } from '../src/turns/appended-entries.mjs';

test('an entry is given once its line is whole, though a chunk ends inside it, or inside one of its characters', () => {
  const text = Buffer.from('{"a":"é"}\n{"b":1}\n');
  const inTheCharacter = text.indexOf(0xc3) + 1;
  const entriesOf = entrySplitter();
  assert.deepEqual(entriesOf(text.subarray(0, inTheCharacter)), []);
  assert.deepEqual(entriesOf(text.subarray(inTheCharacter, -1)), [{ a: 'é' }]);
  assert.deepEqual(entriesOf(text.subarray(-1)), [{ b: 1 }]);
});

test('a line that is no JSON object is left out, and those after it are given', () => {
  assert.deepEqual(entrySplitter()(Buffer.from('not json\n[1]\n\n{"a":1}\n')), [{ a: 1 }]);
});
