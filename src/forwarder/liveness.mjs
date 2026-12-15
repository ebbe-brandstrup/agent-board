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

/**
 * Whether a wait that needs a forwarder asks for one now: at once, then once each `every`, a slice
 * of the forwarder lease (`leaseSlice`), so a wait notices a forwarder gone, or has one started where
 * the board allows it, at most that much later.
 *
 * @param {{ askedAt: number | undefined, now: number, every: number }} input when the wait last
 *   asked, undefined where it has not; the time; and how often it asks
 * @returns {boolean}
 */
export function forwarderAskDue({ askedAt, now, every }) {
  return askedAt === undefined || now - askedAt >= every;
}
const RECORD = { holder: 'text', until: 'time', pid: 'text?' };
const REFUSAL = { code: 'bad-record', what: "a forwarder's record" };

/**
 * @typedef {Readonly<{ holder: string, until: string, pid?: string }>} ForwarderRecord a running forwarder, by a
 *   token of its own, and the time its record lapses unless a later pass renews it, and the id of its
 *   process, as text, where its board's store says it
 */

/**
 * One rule says whether a board has a forwarder: a forwarder's record is live while its expiry is in
 * the future, and the board has a forwarder while any record it keeps is live. The local board keeps
 * one, the board's forwarder lease, and a NATS board one per forwarder. A running forwarder renews
 * its record as its work progresses (`runForwarding`), so a record is live while its forwarder
 * decides requests and lapses where it stops doing so; a forwarder starts only while no other's is
 * live, and one that stops cleanly lets its own go.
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
 * @param {ForwarderRecord} record the lease its holder lets go
 * @param {number} now milliseconds since the epoch
 * @returns {ForwarderRecord} the same holder's record, lapsed from `now`, so the next claim may be made at once
 */
export function releasedRecord(record, now) {
  return Object.freeze({ ...record, until: leaseUntil(now, 0) });
}
