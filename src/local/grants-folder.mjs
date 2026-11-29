import path from 'node:path';
import { grantsFromTables } from '../grants.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { jsonNamesIn, textIfPresent } from './files.mjs';

/**
 * The union of the grants tables in a board's grants folder, as they stand now.
 *
 * @param {string} folder the board's grants folder
 * @returns {Promise<Map<string, object>>} grants that let no one do anything where there are no tables
 * @throws {BoardRefusal} `bad-grants` for a table that is not JSON, or that `grantsFromTables` refuses
 */
export async function readGrants(folder) {
  const names = await jsonNamesIn(folder);
  const texts = await Promise.all(names.map(async (name) => [name, await textIfPresent(path.join(folder, name))]));
  return grantsFromTables(texts.filter(([, text]) => text !== undefined).map(([name, text]) => tableOf(name, text)));
}

function tableOf(name, text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-grants', `the grants table ${name} is not JSON: ${error.message}`);
  }
}
