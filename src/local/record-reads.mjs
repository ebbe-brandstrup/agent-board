import { setTimeout as sleep } from 'node:timers/promises';
import { BoardRefusal } from '../refusal.mjs';
import { openRecordForReading, RecordUnavailable } from './record-store.mjs';

const POLL_MS = 20;
/** How long a command waits for the record while it is not available before refusing `no-board`. */
export const RECORD_WAIT_MS = 5000;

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
 * @returns {Promise<T>} the query's answer, waiting up to `RECORD_WAIT_MS` while the record is not available
 * @throws {BoardRefusal} `no-board` where it stays unavailable that long
 * @template T
 */
export async function answerFromRecord(folder, query) {
  const deadline = Date.now() + RECORD_WAIT_MS;
  for (;;) {
    try {
      return await readRecord(folder, query);
    } catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
      if (Date.now() >= deadline) throw new BoardRefusal('no-board', `${error.message}; a running forwarder finishes what a stopped one left`);
    }
    await sleep(POLL_MS);
  }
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
