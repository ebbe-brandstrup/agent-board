import path from 'node:path';
import { grantsFromTables } from '../grants.mjs';
import { jsonNamesIn, textIfPresent } from './files.mjs';

/**
 * The union of the grants tables in a board's grants folder, as they stand now.
 *
 * @param {string} folder the board's grants folder
 * @returns {Promise<import('../grants.mjs').Grants>} grants that let no one do anything where there
 *   are no tables, with each table the board refused, or grant it left out, among their faults
 */
export async function readGrants(folder) {
  const names = await jsonNamesIn(folder);
  const texts = await Promise.all(names.map(async (name) => ({ name, text: await textIfPresent(path.join(folder, name)) })));
  return grantsFromTables(texts.filter(({ text }) => text !== undefined));
}
