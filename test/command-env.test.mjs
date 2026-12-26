import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { envOver } from './support/values/command-env.mjs';

test("a case's environment over a board's keeps both preloads, the case's first, and every other variable with the case's winning", () => {
  const board = { BOARD_CONFIG: '/b/config.json', SHARED: 'board', NODE_OPTIONS: '--import=board.mjs' };
  const own = { SHARED: 'case', HELD: '/s/marker', NODE_OPTIONS: '--import=case.mjs' };
  assert.deepEqual(envOver(board, own), { BOARD_CONFIG: '/b/config.json', SHARED: 'case', HELD: '/s/marker', NODE_OPTIONS: '--import=case.mjs --import=board.mjs' });
});

test('a preload on one side only is kept as it is, and neither side having one leaves NODE_OPTIONS out', () => {
  assert.equal(envOver({ NODE_OPTIONS: '--import=board.mjs' }, { A: '1' }).NODE_OPTIONS, '--import=board.mjs');
  assert.equal(envOver({ A: '1' }, { NODE_OPTIONS: '--import=case.mjs' }).NODE_OPTIONS, '--import=case.mjs');
  assert.equal('NODE_OPTIONS' in envOver({ A: '1' }, { B: '2' }), false);
});
