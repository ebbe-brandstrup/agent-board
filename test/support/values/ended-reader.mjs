/**
 * The codes with which a write or an end of a stream fails because its other end is closed: `EPIPE`
 * for a write, `ENOTCONN` for a socket pair's end, and `ECONNRESET` for a socket the other end reset.
 * A child's standard streams are pipes or socket pairs, as the platform makes them, so a command
 * that ends without reading its input can make its writer fail with any of these.
 */
const READER_GONE = new Set(['EPIPE', 'ENOTCONN', 'ECONNRESET']);

/**
 * @param {unknown} error what a write to a command's standard input, or its end, failed with
 * @returns {boolean} whether it failed only because the command had closed its end first, which a
 *   run takes as the command leaving its input unread, not as a failure
 */
export function isAnEndedReader(error) {
  return READER_GONE.has(error?.code);
}
