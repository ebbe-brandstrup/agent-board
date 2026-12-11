import { fstatSync, ftruncateSync, writeSync } from 'node:fs';

/**
 * The environment variable a started forwarder is run with, naming the most bytes its standard
 * output, a file in the board folder, holds (`forwarderStarter`). A `board forward` run without it
 * prints every line, as it does by hand.
 */
export const OUTPUT_LIMIT_VARIABLE = 'BOARD_FORWARDER_OUTPUT_LIMIT';

/**
 * The lines a started forwarder keeps in its output file: what it forwards, the faults of the
 * grants a person must act on, and, written by the command that ends it, why it stopped. A line
 * for each pass that did something is left out, and a file that a line would take past its limit
 * is cut back to the first line, which says what the run forwards, so the file never holds more
 * than the limit and a line or two.
 *
 * @param {(value: unknown) => void} emit prints one line as `board forward` does by hand
 * @param {Record<string, string | undefined>} env the process's environment
 * @param {{ fd?: number }} [options] the file written to, standard output by default
 * @returns {(value: unknown) => void} `emit` itself where `OUTPUT_LIMIT_VARIABLE` is not set, and
 *   otherwise a line writer that keeps the file within the limit
 */
export function keptWithinLimit(emit, env, { fd = 1 } = {}) {
  const limit = Number(env[OUTPUT_LIMIT_VARIABLE]);
  if (!Number.isSafeInteger(limit) || limit <= 0) return emit;
  let startLength;
  return (value) => {
    if (Object.hasOwn(value, 'pass')) return;
    const line = `${JSON.stringify(value)}\n`;
    const length = Buffer.byteLength(line);
    startLength ??= length;
    if (fstatSync(fd).size + length > limit) ftruncateSync(fd, startLength);
    writeSync(fd, line);
  };
}
