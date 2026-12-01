import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Position } from '../src/position.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("the board's start is place 0 in every source", () => {
  assert.equal(Position.parse(undefined).of('posts from run/builder'), 0);
});

test('a position moved on reads back from its text with each source where it was left, and keeps only the sources still read', () => {
  const moved = Position.parse(undefined).movedTo(new Map([['a', 3], ['b', 7]]), ['a', 'b']);
  const again = Position.parse(moved.toString()).movedTo(new Map([['b', 9]]), ['b', 'c']);
  assert.deepEqual([again.of('a'), again.of('b'), again.of('c')], [0, 9, 0]);
  assert.deepEqual(JSON.parse(again.toString()), { b: 9 });
});

for (const text of ['', 'not json', '[]', '{"a":-1}', '{"a":1.5}', '{"a":"3"}', 'null']) {
  test(`text no read gave is refused as bad-position: ${JSON.stringify(text)}`, () => {
    assert.throws(() => Position.parse(text), refusedAs('bad-position'));
  });
}

test('a position names the sources it has read that are not among those given', () => {
  const position = Position.parse(undefined).movedTo(new Map([['a', 3], ['b', 7]]), ['a', 'b']);
  assert.deepEqual([position.beyond(['a', 'b', 'c']), position.beyond(['b'])], [[], ['a']]);
});
