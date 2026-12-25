import { isLineWithin } from './short-line.mjs';

/** The most characters in a path the board carries. */
export const MAX_PATH_LENGTH = 1024;

/**
 * @param {unknown} value
 * @returns {boolean} whether `value` is an absolute path of one line and at most `MAX_PATH_LENGTH`
 *   characters. Whether anything is there is not asked: the path may be another machine's or a
 *   container's.
 */
export function isAbsolutePath(value) {
  return isLineWithin(value, MAX_PATH_LENGTH) && value.startsWith('/');
}
