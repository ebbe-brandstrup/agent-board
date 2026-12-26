import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';

/** The recorder's view beside a board kept in a folder: outside it, since nothing in the board's folder is derived from its record. */
const VIEW_BESIDE_FOLDER = 'board.sqlite';

/**
 * @param {string} folder the folder a board is kept in
 * @returns {string} where the recorder keeps that board's view where it is named none: `board.sqlite`
 *   in the folder that holds the board's folder
 */
export function defaultViewOf(folder) {
  return path.join(path.dirname(folder), VIEW_BESIDE_FOLDER);
}

/**
 * The file a recorder keeps its view in.
 *
 * @param {{ named: string | undefined, board: string | undefined, cwdOf: () => string }} input `named`, the
 *   file `--view` names; `board`, the board's own view (`defaultViewOf`), undefined for a board kept
 *   in no folder; `cwdOf`, the folder the recorder runs in, asked for only for a relative `named`
 * @returns {string} `named` resolved against that folder where given, otherwise the board's own view
 * @throws {BoardRefusal} `bad-invocation` where neither names a file
 */
export function viewFileOf({ named, board, cwdOf }) {
  const file = named ?? board;
  if (file === undefined) throw new BoardRefusal('bad-invocation', 'a NATS board has no folder to keep the view beside, so name its file with --view');
  return path.isAbsolute(file) ? file : path.resolve(cwdOf(), file);
}
