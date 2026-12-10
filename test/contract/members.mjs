/** The members every contract case runs with, and who works with whom among them. */
export const MEMBERS = Object.freeze({
  orchestrator: 'run/orchestrator',
  builder: 'run/builder',
  critic: 'run/critic',
  outsider: 'run/outsider',
  studioCritic: 'studio/agent-board/critic',
});

const { orchestrator, builder, critic, outsider, studioCritic } = MEMBERS;

export const GRANTS = Object.freeze({
  members: {
    [orchestrator]: { address: [builder, critic], read: [builder, critic] },
    [builder]: { address: [critic, orchestrator, studioCritic] },
    [critic]: { address: [builder, orchestrator], read: [builder] },
    [outsider]: {},
    [studioCritic]: { address: [builder] },
  },
});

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
