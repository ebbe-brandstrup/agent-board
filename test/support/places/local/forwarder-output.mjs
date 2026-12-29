import { readFile } from 'node:fs/promises';
import { saidIn } from '../run-board.mjs';

/**
 * The lines a forwarder has said in its output file `file`, each without the version it carries; none while the file is not
 * there. A started forwarder makes the board's output file a moment after it claims the board, so a
 * live lease does not mean the file is there yet: a case waits for what it needs to have been said
 * by `eventually` over this.
 *
 * @param {string} file
 * @returns {Promise<object[]>}
 * @throws {Error} where a line carries no version, or is not JSON
 */
export async function linesSaid(file) {
  try {
    return (await readFile(file, 'utf8')).split('\n').filter(Boolean).map(saidIn);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}
