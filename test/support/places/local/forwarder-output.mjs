import { readFile } from 'node:fs/promises';

/**
 * The lines a forwarder has said in its output file `file`, each parsed; none while the file is not
 * there. A started forwarder makes the board's output file a moment after it claims the board, so a
 * live lease does not mean the file is there yet: a case waits for what it needs to have been said
 * by `eventually` over this.
 *
 * @param {string} file
 * @returns {Promise<object[]>}
 */
export async function linesSaid(file) {
  try {
    return (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}
