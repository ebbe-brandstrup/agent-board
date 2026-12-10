import { isLive, leaseUntil } from '../lease.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';

const HEARTBEAT = { until: 'time' };
const REFUSAL = { code: 'bad-record', what: 'a heartbeat' };

/**
 * @typedef {Readonly<{ until: string }>} Heartbeat the time its member is present until
 */

/**
 * @param {number} now milliseconds since the epoch
 * @param {number} ttl milliseconds the member stays present
 * @returns {Heartbeat}
 */
export function heartbeatFor(now, ttl) {
  return Object.freeze({ until: leaseUntil(now, ttl) });
}

/** @param {Heartbeat} heartbeat @returns {string} the text of a member's heartbeat file */
export function serialiseHeartbeat(heartbeat) {
  return JSON.stringify(heartbeat);
}

/**
 * @param {string} text a heartbeat file's text
 * @returns {Heartbeat}
 * @throws {BoardRefusal} `bad-record` for text that is not a heartbeat `serialiseHeartbeat` writes
 */
export function parseHeartbeat(text) {
  let plain;
  try {
    plain = JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a heartbeat is JSON: ${error.message}`);
  }
  return Object.freeze(shaped(plain, HEARTBEAT, REFUSAL));
}

/**
 * @param {Heartbeat | undefined} heartbeat a member's heartbeat, or undefined where it has none
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the heartbeat has not lapsed
 */
export function isPresent(heartbeat, now) {
  return heartbeat !== undefined && isLive(heartbeat.until, now);
}
