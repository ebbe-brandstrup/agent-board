import { whileBusy } from '../busy.mjs';
import { isForwarderLive } from './forwarder-record.mjs';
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
 * The answer of a query over the record, waiting for the record for as long as another connection
 * holds it, however long, on the board's clock, letting other work run between tries.
 *
 * A record a forwarder stopped part way through a commit refuses every reader until a forwarder
 * rolls the commit back. That is waited out only while a forwarder's record is live, which the lease
 * says and no clock: with none live nothing is going to roll it back, so the query refuses `no-board`,
 * or answers `orElse()` where its caller treats a record it cannot read as nothing yet, as a receiver's
 * look does.
 *
 * @param {{ record: string, forwarders: string }} folder
 * @param {(record: object) => T} query
 * @param {{ timing: Pick<import('../timing.mjs').Timing, 'clock'>, orElse?: () => T }} options
 * @returns {Promise<T>} the query's answer
 * @throws {BoardRefusal} `no-board` where the record is left mid-commit and no forwarder is live,
 *   unless `orElse` is given
 * @template T
 */
export async function answerFromRecord(folder, query, { timing: { clock }, orElse }) {
  try {
    return await whileBusy(() => readRecord(folder, query), {
      clock,
      isBusy: (error) => error instanceof RecordUnavailable,
      onBusy: async (error) => {
        if (isLeftMidCommit(error) && !(await isForwarderLive(folder.forwarders, clock.now()))) throw new LeftUnfinished(error);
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
