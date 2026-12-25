import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { defaultViewOf, viewFileOf } from '../src/recorder/view-file.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test("a board kept in a folder keeps its recorder's view as board.sqlite beside that folder, not inside it", () => {
  assert.equal(defaultViewOf('/state/boards/team'), '/state/boards/board.sqlite');
  assert.equal(defaultViewOf('/state/boards/team/'), '/state/boards/board.sqlite');
});

test('the view is the file --view names, resolved against the folder the recorder runs in, in place of the board\'s own', () => {
  assert.equal(viewFileOf({ named: 'views/mine.sqlite', board: '/state/boards/board.sqlite', cwdOf: () => '/work' }), '/work/views/mine.sqlite');
  assert.equal(viewFileOf({ named: '/views/mine.sqlite', board: '/state/boards/board.sqlite', cwdOf: () => assert.fail('the folder the recorder runs in was asked for') }), '/views/mine.sqlite');
});

test('with no --view the view is the board\'s own, and a board with none, as a NATS board has none, is refused as bad-invocation', () => {
  assert.equal(viewFileOf({ named: undefined, board: '/state/boards/board.sqlite', cwdOf: () => assert.fail('the folder the recorder runs in was asked for') }), '/state/boards/board.sqlite');
  assert.throws(() => viewFileOf({ named: undefined, board: undefined, cwdOf: () => assert.fail('the folder the recorder runs in was asked for') }), (error) => refusedAs('bad-invocation')(error) && /--view/.test(error.message));
});
