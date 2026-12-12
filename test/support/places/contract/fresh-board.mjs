import { GRANTS } from '../../values/members.mjs';

/**
 * Registers the hooks that give each test of a case a fresh board with the members' grants and a
 * running forwarder, and returns a getter for the board.
 *
 * @param {object} hooks `beforeEach` and `afterEach` from `node:test`
 * @param {() => Promise<object>} newBoard the adapter's board factory
 */
export function freshBoardForEachTest({ beforeEach, afterEach }, newBoard) {
  let board;
  beforeEach(async () => {
    board = await newBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());
  return () => board;
}
