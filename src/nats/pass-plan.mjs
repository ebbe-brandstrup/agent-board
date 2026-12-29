/** The kinds of ask a NATS forwarder's pass makes, each answered as `forwardingPass` says. */
export const PASS_ASKS = Object.freeze({
  followPublished: 'follow-published', lastWaiting: 'last-waiting', grants: 'grants', publishLists: 'publish-lists', decide: 'decide',
  publishRetirements: 'publish-retirements', return: 'return', undeliverable: 'undeliverable', publishThreads: 'publish-threads',
});

/**
 * What a forwarder does before it says it forwards, as the steps it asks for: it publishes whom each member may
 * address, so a member that asks once the forwarder has said so is not refused for the want of a list. What is
 * published is followed before the tables are read, as `publishedKeys` asks.
 *
 * @returns {Generator<object, void, unknown>} its asks are `forwardingPass`'s of the same names
 */
export function* opening() {
  yield { ask: PASS_ASKS.followPublished };
  const grants = yield { ask: PASS_ASKS.grants };
  yield { ask: PASS_ASKS.publishLists, grants };
}

/**
 * The plan of one pass of the NATS board's forwarder, as the steps it asks for, in the order that keeps what
 * each does true:
 * - What is published of the grants is followed before the tables are read, as `publishedKeys` asks.
 * - The newest request that waits is looked for before the tables are read, and no later one is decided. A
 *   refusal is final, and a request may be written once the tables came to allow it, so each is judged only by
 *   tables read after it was written.
 * - The returns are written before the undeliverable facts, as a message returned waits for none.
 * - The threads are published last, as every step before may change one.
 *
 * @returns {Generator<object, { faults: import('../grants.mjs').GrantsFault[] }, unknown>} whose result is what
 *   the tables left out. Its asks:
 *   - `{ ask: PASS_ASKS.followPublished }`: reads the lists and the successors published since the last pass
 *   - `{ ask: PASS_ASKS.lastWaiting }`: the newest request that waits, whoever's it is, or null
 *   - `{ ask: PASS_ASKS.grants }`: the grants as the tables give them now
 *   - `{ ask: PASS_ASKS.publishLists, grants }`: publishes whom each member may address
 *   - `{ ask: PASS_ASKS.decide, grants, last }`: decides the requests that wait up to `last`, none where it is null
 *   - `{ ask: PASS_ASKS.publishRetirements, grants }`: publishes each retired member's successor
 *   - `{ ask: PASS_ASKS.return, grants }`: returns the messages of members retired
 *   - `{ ask: PASS_ASKS.undeliverable }`: writes the undeliverable facts that are due
 *   - `{ ask: PASS_ASKS.publishThreads }`: publishes the threads that changed
 */
export function* forwardingPass() {
  yield { ask: PASS_ASKS.followPublished };
  const last = yield { ask: PASS_ASKS.lastWaiting };
  const grants = yield { ask: PASS_ASKS.grants };
  yield { ask: PASS_ASKS.publishLists, grants };
  yield { ask: PASS_ASKS.decide, grants, last };
  yield { ask: PASS_ASKS.publishRetirements, grants };
  yield { ask: PASS_ASKS.return, grants };
  yield { ask: PASS_ASKS.undeliverable };
  yield { ask: PASS_ASKS.publishThreads, grants };
  return { faults: grants.faults };
}
