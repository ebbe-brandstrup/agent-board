import { BOARD_FORM } from '../board-form.mjs';
import { BoardRefusal } from '../refusal.mjs';

const START_ANEW = 'this build does not read it, so start a new board folder';

/** What is seen at a place the board keeps data in (`boardData` in `board-folder.mjs`). */
const HOLDS_DATA = Object.freeze({ 'absent': false, 'empty folder': false, 'file': true, 'folder holding something': true, 'unreadable': true });

/**
 * @typedef {'absent' | 'empty folder' | 'file' | 'folder holding something' | 'unreadable'} Seen
 *   what is at one of the places the board keeps data in: nothing; a folder that holds nothing; a
 *   file or anything else that is not a folder; a folder that holds an entry; or what could not be
 *   looked at
 */

/**
 * What an opener of a local board does with its folder, judged from what it saw there, before
 * anything in it is read or written. The form is the folder's as a whole: its record, its views, its
 * forwarder lease and every member's folders are all of the form it names, so no part of it is judged
 * on its own.
 *
 * The form is written before anything else of a board, so where the board's data was seen before the
 * form was looked for, a form was there to be seen, and data seen with no form is an earlier build's.
 *
 * @param {string} root the board folder, as refusals name it
 * @param {{ data: Seen[], form: string | undefined, owner: number | undefined, user: number }} seen
 *   what is at each place the board keeps data in, looked at first; the text the folder names its
 *   form with, undefined where it names none, looked at next; the user id that owns the folder,
 *   undefined where it is not there; and the user id of the opener
 * @returns {'serve' | 'name'} `serve` where it names this build's form (`BOARD_FORM`); `name` where it
 *   names none and holds nothing the board keeps, a new board folder, and the opener owns it or makes
 *   it, as where it is not there
 * @throws {BoardRefusal} `bad-record` where it names any other text, or names none and holds what the
 *   board keeps, as a folder an earlier build made; `no-board` where it is new and another user owns
 *   it (`folderNotMadeYet`)
 */
export function folderFormDecision(root, { data, form, owner, user }) {
  if (form === BOARD_FORM) return 'serve';
  if (form !== undefined) throw new BoardRefusal('bad-record', `the board folder ${root} names the form ${JSON.stringify(form)} for what it holds, not ${JSON.stringify(BOARD_FORM)}: another build made it, and ${START_ANEW}`);
  if (data.some((seen) => HOLDS_DATA[seen])) throw new BoardRefusal('bad-record', `the board folder ${root} holds a board but names no form for it, as one an earlier build made does: ${START_ANEW}`);
  if (owner !== undefined && owner !== user) throw folderNotMadeYet(root);
  return 'name';
}

/**
 * @param {string} root the board folder
 * @returns {BoardRefusal} `no-board`: the board folder is not made, and the opener may not make it,
 *   as where another user owns it, or its user may not write where it would be made
 */
export function folderNotMadeYet(root) {
  return new BoardRefusal('no-board', `the board folder ${root} is not made yet, and this user may not make it: the first board command or forwarder of the user who owns the folder, or who may make it where it is not there, makes it, and a member's commands use it from then on`);
}
