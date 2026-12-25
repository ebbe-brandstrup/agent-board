import path from 'node:path';
import { makeBoardFolder, makeOwnFolder } from '../../../../src/local/board-folders.mjs';
import { writeAtomically } from '../../../../src/local/files.mjs';

/*
 * Files a case writes on a local board where the board's own writers do not, each made as the board
 * makes its folders, so what a case places reads as the board's own.
 */

/** Writes a file atomically inside a board folder that is no member's own, making its folders with their modes first (`makeBoardFolder`); `now` is as `writeAtomically` takes it. */
export async function writeInBoard(root, file, text, now) {
  await makeBoardFolder(root, path.dirname(file));
  await writeAtomically(file, text, now);
}

/** Writes a file atomically inside the member's own folders, making its folders first (`makeOwnFolder`); `now` is as `writeAtomically` takes it. */
export async function writeInOwnFolder(own, file, text, now) {
  await makeOwnFolder(own, path.dirname(file));
  await writeAtomically(file, text, now);
}
