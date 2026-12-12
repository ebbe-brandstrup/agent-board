import { BoardRefusal } from '../refusal.mjs';
import { isLive as leaseIsLive, leaseUntil } from '../lease.mjs';
import { shaped } from '../shape.mjs';

/** How many times a kept record is renewed within the length it stays live. */
export const RENEWALS_PER_LEASE = 4;

/**
 * @param {number} length milliseconds a forwarder's record stays live
 * @returns {number} the slice of it that paces looking at the record, the renewals' and a waiting
 *   post's alike: at least 1 ms
 */
export function leaseSlice(length) {
  return Math.max(1, Math.floor(length / RENEWALS_PER_LEASE));
}
const RECORD = { holder: 'text', until: 'time', pid: 'text?' };
const REFUSAL = { code: 'bad-record', what: "a forwarder's record" };

/**
 * @typedef {Readonly<{ holder: string, until: string, pid?: string }>} ForwarderRecord a running forwarder, by a
 *   token of its own, and the time its record lapses unless a later pass renews it, and the id of its
 *   process, as text, where its board's store says it
 */

/**
 * One rule says whether a board has a forwarder: each forwarder keeps a record of its own, live
 * while its expiry is in the future, and the board has a forwarder while any record is live. A
 * running forwarder renews its record as its work progresses (`runForwarding`), so a record is live
 * while its forwarder decides requests and lapses where it stops doing so; a forwarder starts only
 * while no other's is live, and one that stops cleanly removes its own.
 *
 * @param {string} holder the forwarder's token
 * @param {number} now milliseconds since the epoch
 * @param {number} length milliseconds the record stays live, the board's forwarder lease
 * @param {string} [pid] the id of the forwarder's process, which whoever started it may use to find it
 * @returns {ForwarderRecord}
 */
export function forwarderRecord(holder, now, length, pid) {
  return Object.freeze({ holder, until: leaseUntil(now, length), ...(pid === undefined ? {} : { pid }) });
}

/** @param {ForwarderRecord} record @returns {string} the text of the forwarder's record file */
export function serialiseForwarderRecord(record) {
  return JSON.stringify(record);
}

/**
 * @param {string} text
 * @returns {ForwarderRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not a record `serialiseForwarderRecord` writes
 */
export function parseForwarderRecord(text) {
  let plain;
  try {
    plain = JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a forwarder's record is JSON: ${error.message}`);
  }
  return Object.freeze(shaped(plain, RECORD, REFUSAL));
}

/**
 * @param {ForwarderRecord | undefined} record
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the record's expiry is still to come
 */
export function isLive(record, now) {
  return record !== undefined && leaseIsLive(record.until, now);
}

/**
 * @param {ForwarderRecord[]} records
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the board has a forwarder: any record is live
 */
export function hasLiveForwarder(records, now) {
  return records.some((record) => isLive(record, now));
}

/**
 * What a forwarder taking or renewing its own record does with the other forwarders' records: while
 * any of them is live, the claim is refused; otherwise it names each of them, all lapsed, for
 * removal. The claimant's own record, live or lapsed, neither refuses the claim nor is named.
 *
 * @param {ForwarderRecord[]} records every record in the board's forwarders folder
 * @param {string} holder the claimant's token
 * @param {number} now milliseconds since the epoch
 * @returns {{ refused: true } | { refused: false, lapsed: string[] }} the refusal, or the holders of
 *   the records to remove
 */
export function claimAmong(records, holder, now) {
  const others = records.filter((record) => record.holder !== holder);
  if (hasLiveForwarder(others, now)) return { refused: true };
  return { refused: false, lapsed: others.map((record) => record.holder) };
}
