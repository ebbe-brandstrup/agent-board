import { whileBusy } from '../busy.mjs';
import { leaseSlice } from '../forwarder/liveness.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { openRecordForReading, RecordUnavailable } from './record-store.mjs';

/** What a board whose forwarder has not yet made its record holds: nothing. */
const EMPTY_RECORD = Object.freeze({
  post: () => undefined,
  facts: () => ({}),
  addressed: () => undefined,
  view: () => ({ post: undefined, facts: {} }),
  refusal: () => undefined,
  postsFrom: () => [],
  unacknowledgedTo: () => [],
  unreadAfter: () => [],
  recordsAfter: () => [],
});

/**
 * @returns {Promise<T | undefined>} the query's answer from the record as it is now; undefined where
 *   the record is not available now
 * @template T
 */
export async function pollRecord(folder, query) {
  try {
    return await readRecord(folder, query);
  } catch (error) {
    if (error instanceof RecordUnavailable) return undefined;
    throw error;
  }
}

/**
 * The answer of a query over the record, waiting for the record as `whileBusy` says while another
 * connection holds it. A query has no stop signal of its own: the command's process ends it.
 *
 * A record a forwarder stopped part way through a commit refuses every reader until a forwarder
 * rolls the commit back. That is waited out only while a forwarder is live, as the board's starter
 * answers, which starts one where none is: where none could be had nothing is going to roll it back,
 * so the query refuses `no-board`, or answers `orElse()` where its caller treats a record it cannot
 * read as nothing yet, as a receiver's look does. The starter is asked once in a slice of the
 * forwarder's lease (`leaseSlice`), not at each try.
 *
 * @param {{ record: string, forwarders: string }} folder
 * @param {(record: object) => T} query
 * @param {{ timing: import('../timing.mjs').Timing, starter: { ensure: () => Promise<boolean> }, orElse?: () => T }} options
 *   `starter` is the board's (`forwarderStarter`)
 * @returns {Promise<T>} the query's answer
 * @throws {BoardRefusal} `no-board` where the record is left mid-commit and no forwarder could be
 *   had, unless `orElse` is given
 * @template T
 */
export async function answerFromRecord(folder, query, { timing: { clock, leases }, starter, orElse }) {
  const every = leaseSlice(leases.forwarder);
  let askedAt;
  try {
    return await whileBusy(() => readRecord(folder, query), {
      clock,
      isBusy: (error) => error instanceof RecordUnavailable,
      onBusy: async (error) => {
        if (!isLeftMidCommit(error)) return;
        const now = clock.now();
        if (askedAt !== undefined && now - askedAt < every) return;
        askedAt = now;
        if (!(await starter.ensure())) throw new LeftUnfinished(error);
      },
    });
  } catch (error) {
    if (!(error instanceof LeftUnfinished)) throw error;
    if (orElse !== undefined) return orElse();
    throw new BoardRefusal('no-board', `${error.cause.message}; a running forwarder finishes what a stopped one left`);
  }
}

/** SQLite's extended code for a rollback journal a reader finds hot and may not roll back. */
const READONLY_ROLLBACK = 776;

class LeftUnfinished extends Error {
  constructor(unavailable) {
    super('the record was left mid-commit', { cause: unavailable });
  }
}

function isLeftMidCommit(unavailable) {
  return unavailable.cause?.errcode === READONLY_ROLLBACK;
}

async function readRecord(folder, query) {
  const record = openRecordForReading(folder.record);
  if (record === undefined) return query(EMPTY_RECORD);
  try {
    return await query(record);
  } finally {
    record.close();
  }
}
