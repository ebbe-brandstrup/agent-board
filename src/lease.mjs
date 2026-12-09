import { msOfTime, timeText } from './time-forms.mjs';

/**
 * A lease is a claim that something is alive, made by writing the time it lapses: the writer picks
 * the length, a reader needs only its own clock, so two processes never have to agree on a length.
 */

/**
 * @param {number} now milliseconds since the epoch
 * @param {number} length milliseconds the lease lasts
 * @returns {string} the time the lease lapses, as `Date#toISOString` writes it
 */
export function leaseUntil(now, length) {
  return timeText(now + length);
}

/**
 * @param {string | undefined} until the time a lease lapses, or undefined where there is no lease
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the lease is live: strictly before `until`, and not at it
 */
export function isLive(until, now) {
  return until !== undefined && msOfTime(until) > now;
}
