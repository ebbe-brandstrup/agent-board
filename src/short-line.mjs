/** The most characters in a short line. */
export const MAX_SHORT_LINE_LENGTH = 256;

/** Control characters, which include every ASCII line break, and Unicode's own line terminators. */
const BREAKS_OR_CONTROLS = /[\p{Cc}\u2028\u2029]/u;

/**
 * Whether a value is a short line: the text a member or an installation labels a thing with, which
 * the board carries without reading. It is one line wherever a reader may break one, so it can stand
 * in a line of the board's own, such as a frame's header, and begin no other.
 *
 * @param {unknown} value
 * @returns {boolean} whether `value` is non-empty text of at most `MAX_SHORT_LINE_LENGTH` characters
 *   with no line break or control character in it
 */
export function isShortLine(value) {
  return isLineWithin(value, MAX_SHORT_LINE_LENGTH);
}

/**
 * @param {unknown} value
 * @param {number} most
 * @returns {boolean} whether `value` is a line as a short line is, of at most `most` characters
 */
export function isLineWithin(value, most) {
  return typeof value === 'string' && value !== '' && value.length <= most && !BREAKS_OR_CONTROLS.test(value);
}
