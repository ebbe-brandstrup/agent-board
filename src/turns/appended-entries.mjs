import { open } from 'node:fs/promises';
import { jsonObjectOrUndefined } from '../receiver/json-object.mjs';

const LINE_FEED = 0x0a;

/**
 * Splits what is appended to a file of one JSON object a line into its entries. A line still being
 * written waits for its end, and a line that is no JSON object is left out, as it says nothing of a turn.
 *
 * @returns {(chunk: Buffer) => object[]} given each chunk in order, the entries whose lines it completes
 */
export function entrySplitter() {
  let started = Buffer.alloc(0);
  return (chunk) => {
    const held = Buffer.concat([started, chunk]);
    const end = held.lastIndexOf(LINE_FEED) + 1;
    started = held.subarray(end);
    return held.subarray(0, end).toString('utf8').split('\n').map(jsonObjectOrUndefined).filter((entry) => entry !== undefined);
  };
}

/**
 * Reads a transcript a harness appends to, from its start, and each time after that only what was appended since.
 *
 * @param {string | undefined} file its path; undefined where the harness keeps none yet
 * @returns {() => Promise<object[]>} the entries appended since the last call, none where the file is not there yet
 */
export function appendedEntries(file) {
  const entriesOf = entrySplitter();
  let read = 0;
  return async () => {
    const handle = await opened(file);
    if (handle === undefined) return [];
    try {
      const { size } = await handle.stat();
      if (size <= read) return [];
      const chunk = Buffer.alloc(size - read);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, read);
      read += bytesRead;
      return entriesOf(chunk.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  };
}

async function opened(file) {
  if (typeof file !== 'string') return undefined;
  try {
    return await open(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}
