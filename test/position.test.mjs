import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { Position } from '../src/position.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("the board's start is place 0 in every source", () => {
  assert.equal(Position.parse(undefined, 'this board').of('posts from run/builder'), 0);
});

test('a position moved on reads back from its text with each source where it was left, a source not read this time included', () => {
  const moved = Position.parse(undefined, 'this board').movedTo(new Map([['a', 3], ['b', 7]]));
  const again = Position.parse(moved.toString(), 'this board').movedTo(new Map([['b', 9]]));
  assert.deepEqual([again.of('a'), again.of('b'), again.of('c')], [3, 9, 0]);
  assert.deepEqual(JSON.parse(again.toString()), { board: 'this board', places: { a: 3, b: 9 } });
});

test('a position another board gave is refused as bad-position, saying so, by a board nothing is recorded on yet too', () => {
  const text = Position.parse(undefined, 'another board').movedTo(new Map([['a', 3]])).toString();
  for (const board of ['this board', undefined]) assert.throws(() => Position.parse(text, board), (error) => refusedAs('bad-position')(error) && /another board/.test(error.message) && !error.message.includes(text), String(board));
});

test('a position with a place that names no board is taken by none, one that is not told apart either included', () => {
  assert.throws(() => Position.parse('{"places":{"a":3}}', undefined), refusedAs('bad-position'));
});

test('the position a board nothing was recorded on yet gave is the start of the board it becomes', () => {
  const text = Position.parse(undefined, undefined).toString();
  assert.equal(Position.parse(text, 'this board').movedTo(new Map([['a', 3]])).toString(), JSON.stringify({ board: 'this board', places: { a: 3 } }));
});

for (const text of ['', 'not json', '[]', '{}', '{"places":[]}', '{"places":null}', '{"board":7,"places":{}}', '{"places":{"a":-1}}', '{"places":{"a":1.5}}', '{"places":{"a":"3"}}', '{"places":{"a":3}}', 'null']) {
  test(`text no read gave is refused as bad-position: ${JSON.stringify(text)}`, () => {
    assert.throws(() => Position.parse(text, 'this board'), refusedAs('bad-position'));
  });
}
