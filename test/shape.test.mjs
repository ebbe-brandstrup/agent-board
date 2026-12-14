import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { shaped, kinded } from '../src/shape.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusal = { code: 'bad-thing', what: 'the thing' };
const refusedWith = (pattern) => (error) => error instanceof BoardRefusal && error.code === 'bad-thing' && pattern.test(error.message);

const fields = { name: 'text', note: 'string?', tags: 'list?', more: 'object?' };

test('a shaped value keeps only its declared fields that are present, in declared order', () => {
  const value = { more: {}, note: '', name: 'n', tags: undefined };
  const result = shaped(value, fields, refusal);
  assert.deepEqual(Object.entries(result), [['name', 'n'], ['note', ''], ['more', {}]]);
  assert.notEqual(result, value);
});

for (const value of [7, true, null, 'text', ['name'], undefined]) {
  test(`a value that is not a JSON object is refused with the caller's code: ${JSON.stringify(value) ?? 'undefined'}`, () => {
    assert.throws(() => shaped(value, fields, refusal), refusedWith(/^the thing must be a JSON object/));
  });
}

test('an undeclared key is refused, inherited names included', () => {
  for (const key of ['colour', 'constructor', 'toString', '__proto__']) {
    const value = JSON.parse(`{ "name": "n", ${JSON.stringify(key)}: 1 }`);
    assert.throws(() => shaped(value, fields, refusal), refusedWith(new RegExp(`does not take ${key}`)), key);
  }
});

test('a missing required field is refused', () => {
  assert.throws(() => shaped({ note: 'x' }, fields, refusal), refusedWith(/needs name/));
});

const wrongTypes = {
  'text that is empty': { name: '' },
  'text that is a number': { name: 7 },
  'a string that is a list': { name: 'n', note: ['x'] },
  'a list that is text': { name: 'n', tags: 'x' },
  'an object that is a list': { name: 'n', more: [] },
  'an object that is null': { name: 'n', more: null },
};
for (const [name, value] of Object.entries(wrongTypes)) {
  test(`a field of the wrong type is refused: ${name}`, () => {
    assert.throws(() => shaped(value, fields, refusal), refusedWith(/must be/));
  });
}

const kinds = { local: { folder: 'text?' }, remote: { server: 'text' } };

test('a kinded value is checked against the row its kind names, and keeps its kind', () => {
  assert.deepEqual(kinded({ kind: 'remote', server: 's' }, { key: 'kind', kinds }, refusal), { kind: 'remote', server: 's' });
  assert.throws(() => kinded({ kind: 'remote', folder: '/f' }, { key: 'kind', kinds }, refusal), refusedWith(/does not take folder/));
});

test('an absent kind is the default where one is given, and refused where none is', () => {
  assert.deepEqual(kinded({ folder: '/f' }, { key: 'kind', kinds, absent: 'local' }, refusal), { kind: 'local', folder: '/f' });
  assert.throws(() => kinded({ folder: '/f' }, { key: 'kind', kinds }, refusal), refusedWith(/kind/));
});

for (const kind of ['other', ['local'], 7, null, 'constructor', 'toString', '__proto__']) {
  test(`a kind that names no row is refused: ${JSON.stringify(kind)}`, () => {
    assert.throws(() => kinded({ kind }, { key: 'kind', kinds, absent: 'local' }, refusal), refusedWith(/names the kind/));
  });
}

test('a kinded value that is not a JSON object is refused', () => {
  assert.throws(() => kinded(7, { key: 'kind', kinds, absent: 'local' }, refusal), refusedWith(/must be a JSON object/));
});
