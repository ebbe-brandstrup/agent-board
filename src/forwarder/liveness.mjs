import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';

/** The shortest time a forwarder's record stays live after its last pass. */
export const LIVENESS_FLOOR_MS = 2000;

/** How many times a kept record is renewed within the span it stays live. */
export const RENEWALS_PER_SPAN = 4;
const RECORD = { holder: 'text', until: 'time' };
const REFUSAL = { code: 'bad-record', what: "a forwarder's record" };

/**
 * @typedef {Readonly<{ holder: string, until: string }>} ForwarderRecord a running forwarder, by a
 *   token of its own, and the time its record lapses unless a later pass renews it
 */

/**
 * One rule says whether a board has a forwarder: each forwarder keeps a record of its own, live
 * while its expiry is in the future, and the board has a forwarder while any record is live. A
 * running forwarder renews its record on a timer of its own, however long a
 * pass takes; a forwarder starts only while no other's is live, and one that stops cleanly removes
 * its own.
 *
 * @param {string} holder the forwarder's token
 * @param {number} now milliseconds since the epoch
 * @param {number} [watch] the forwarder's interval between passes
 * @returns {ForwarderRecord} a record that outlives a few missed renewals
 */
export function forwarderRecord(holder, now, watch = 0) {
  return Object.freeze({ holder, until: new Date(now + livenessSpan(watch)).toISOString() });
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
  return record !== undefined && Date.parse(record.until) > now;
}

/**
 * @param {ForwarderRecord[]} records
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the board has a forwarder: any record is live
 */
export function hasLiveForwarder(records, now) {
  return records.some((record) => isLive(record, now));
}

/** How long a forwarder's record stays live after it is written, for a forwarder passing every `watch` ms. */
export function livenessSpan(watch = 0) {
  return Math.max(LIVENESS_FLOOR_MS, 3 * watch);
}

