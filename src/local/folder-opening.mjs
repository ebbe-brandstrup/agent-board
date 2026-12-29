import { lstat, readdir, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { BOARD_FORM } from '../board-form.mjs';
import { boardFolder } from './board-folder.mjs';
import { makeBoard, makeBoardFolder, writerInBoard } from './board-folders.mjs';
import { isUnreadable, textIfPresent } from './files.mjs';
import { folderFormDecision, folderNotMadeYet } from './folder-form.mjs';
import { writeOnce } from './owned-record.mjs';

/**
 * Opens a board folder in this build's form, before anything in it is read or written. It looks at
 * the folder once, in the order the form's rule needs, the board's data first and then the form, as
 * the form is written before any data: so data seen with no form is an earlier build's, however many
 * commands open a new board at once. `folderFormDecision` judges what it saw. A new folder is made a
 * board named this build's form, the form written before anything else of it, once, whoever comes
 * first (`writeOnce`). A folder that names this build's form is left as it is.
 *
 * @param {string} root the board folder
 * @param {() => number} now milliseconds since the epoch, which stamps the form's temporary file
 * @throws {import('../refusal.mjs').BoardRefusal} as `folderFormDecision` refuses, and `no-board`
 *   (`folderNotMadeYet`) where the folder is not there and its user may not make it; with nothing in
 *   the folder written
 */
export async function boardFolderInThisForm(root, now) {
  const folder = boardFolder(root);
  if (folderFormDecision(root, { ...(await seenInFormOrder(folder)), user: userInfo().uid }) === 'name') await madeNamingItsForm(folder, now);
}

/**
 * Checks a board folder's form for a read-only operation without creating directories or writing
 * `form` when the folder is absent or unmade by its owner. Still refuses `bad-record` for a folder
 * naming another form or holding unformed data, and `no-board` for another user's unmade folder.
 *
 * @param {string} root the board folder
 */
export async function boardFolderFormChecked(root) {
  folderFormDecision(root, { ...(await seenInFormOrder(boardFolder(root))), user: userInfo().uid });
}

/** What is at each place of the board's data, then the form, then the folder's owner. */
async function seenInFormOrder(folder) {
  const data = [];
  for (const place of folder.boardData) data.push(await seenAt(place));
  const form = await textIfPresent(folder.form);
  return { data, form, owner: await ownerOf(folder.root) };
}

/** @returns {Promise<import('./folder-form.mjs').Seen>} */
async function seenAt(place) {
  try {
    if (!(await lstat(place)).isDirectory()) return 'file';
    return (await readdir(place)).length > 0 ? 'folder holding something' : 'empty folder';
  } catch (error) {
    if (error?.code === 'ENOENT') return 'absent';
    if (isUnreadable(error)) return 'unreadable';
    throw error;
  }
}

async function ownerOf(root) {
  try {
    return (await stat(root)).uid;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Makes the board folder, its form named in it first, and then the folders `makeBoard` makes. */
async function madeNamingItsForm(folder, now) {
  await madeWhereItMayBe(folder.root);
  await writeOnce(writerInBoard(folder.root, folder.root), folder.form, BOARD_FORM, now);
  await makeBoard(folder.root);
}

/** Makes the board folder; refused `no-board` where its user may not write where it would be made. */
async function madeWhereItMayBe(root) {
  try {
    await makeBoardFolder(root, root);
  } catch (error) {
    if (isUnreadable(error)) throw folderNotMadeYet(root);
    throw error;
  }
}
