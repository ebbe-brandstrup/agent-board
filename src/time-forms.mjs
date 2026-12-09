/**
 * Turns a time the board was given from one form into another: milliseconds since the epoch, the
 * text `Date#toISOString` writes, and a `Date`. It reads no clock; the board reads the time only
 * from the clock it is given, and this is the one module beside that clock that makes a `Date`.
 */

/**
 * @param {number} ms milliseconds since the epoch
 * @returns {string} the time as `Date#toISOString` writes it
 * @throws {RangeError} where `ms` is no time a `Date` holds
 */
export function timeText(ms) {
  return new Date(ms).toISOString();
}

/**
 * @param {string} text a time as `Date#toISOString` writes it
 * @returns {number} milliseconds since the epoch; NaN for text that is no time
 */
export function msOfTime(text) {
  return Date.parse(text);
}

/**
 * @param {number} ms milliseconds since the epoch
 * @returns {Date} the time as a `Date`, for a library that takes one
 */
export function dateAt(ms) {
  return new Date(ms);
}
