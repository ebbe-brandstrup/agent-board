import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { Position } from '../src/position.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("the board's start is place 0 in every source", () => {
  assert.equal(Position.parse(undefined, 'this board').of('posts from run/builder'), 0);
});

test('a position moved on reads back from its text with each source where it was left and each part of its witness, those of a source not read this time included', () => {
  const moved = Position.parse(undefined, 'this board').movedTo(new Map([['a', 3], ['b', 7]]), { a: 'x', b: 'y' });
  const again = Position.parse(moved.toString(), 'this board').movedTo(new Map([['b', 9]]), { b: 'z' });
  assert.deepEqual([again.of('a'), again.of('b'), again.of('c')], [3, 9, 0]);
  assert.deepEqual(JSON.parse(again.toString()), { board: 'this board', places: { a: 3, b: 9 }, witness: { a: 'x', b: 'z' } });
});

test('a position with a place is not the start, and one that gave no record since is as it was', () => {
  const start = Position.parse(undefined, 'this board');
  const moved = start.movedTo(new Map([['a', 3]]), { a: 'x' });
  assert.deepEqual([start.isTheStart, moved.isTheStart, moved.movedTo(new Map(), { a: 'y' }).toString()], [true, false, moved.toString()]);
});

test('a position another board gave is refused as bad-position, saying so, by a board nothing is recorded on yet too', () => {
  const text = Position.parse(undefined, 'another board').movedTo(new Map([['a', 3]]), { a: 'x' }).toString();
  for (const board of ['this board', undefined]) assert.throws(() => Position.parse(text, board), (error) => refusedAs('bad-position')(error) && /another board/.test(error.message) && !error.message.includes(text), String(board));
});

test('a position with a place that names no board is taken by none, one that is not told apart either included', () => {
  assert.throws(() => Position.parse('{"places":{"a":3},"witness":{}}', undefined), refusedAs('bad-position'));
});

test('the position a board nothing was recorded on yet gave is the start of the board it becomes', () => {
  const text = Position.parse(undefined, undefined).toString();
  assert.equal(Position.parse(text, 'this board').movedTo(new Map([['a', 3]]), { a: 'x' }).toString(), JSON.stringify({ board: 'this board', places: { a: 3 }, witness: { a: 'x' } }));
});

for (const text of ['', 'not json', '[]', '{}', '{"places":[],"witness":{}}', '{"places":null,"witness":{}}', '{"board":7,"places":{},"witness":{}}', '{"places":{"a":-1},"witness":{}}', '{"places":{"a":1.5},"witness":{}}', '{"places":{"a":"3"},"witness":{}}', '{"places":{"a":3},"witness":{}}', '{"board":"this board","places":{"a":3}}', '{"board":"this board","places":{"a":3},"witness":"x"}', 'null']) {
  test(`text no read gave is refused as bad-position: ${JSON.stringify(text)}`, () => {
    assert.throws(() => Position.parse(text, 'this board'), refusedAs('bad-position'));
  });
}
