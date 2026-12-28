import { rm } from 'node:fs/promises';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { loadSqlite } from '../../../../src/local/sqlite.mjs';
import { BoardId } from '../../../../src/ids.mjs';
import { readOwnedRecord } from '../../../../src/local/owned-record.mjs';
import { inTransaction, isHeld } from '../../../../src/local/record-hold.mjs';
import { newFact } from '../../../../src/records.mjs';
import { recordedAsDecided } from './decided-records.mjs';
import { STORED_TEXT } from '../damaged-records-suite.mjs';
import { eventually, NO_CASE } from '../../values/watchdog.mjs';

const { DatabaseSync } = await loadSqlite();

/** Each way a post's row can hold no record: the text that takes its place, from the text it held. */
const DAMAGES = {
  'text that is no record': () => STORED_TEXT,
  'a record of no kind': () => JSON.stringify({ [STORED_TEXT]: 1 }),
  'bytes that are no text': () => new TextEncoder().encode(STORED_TEXT),
  "another message's record": (held) => held.replaceAll(/01[0-9A-Z]{24}/g, '01KCB6Y0P0000000000000000Z').replace(/"text":"[^"]*"/, `"text":"${STORED_TEXT}"`),
};
export const damagesOnDisk = Object.keys(DAMAGES);

/** Posts a message for each of `damages` and leaves the record holding its post damaged so. @returns {Promise<BoardId[]>} their ids, in order */
export async function placeDamaged(board, damages, { from, to }) {
  const ids = [];
  for (const _ of damages) ids.push(BoardId.parse((await board.port().post({ from, to, text: 'whole when posted' })).id.toString()));
  await editedInRecord(board, (database) => damages.forEach((damage, index) => {
    const id = ids[index].toString();
    const { record } = database.prepare('SELECT record FROM posts WHERE id = ?').get(id);
    database.prepare('UPDATE posts SET record = ? WHERE id = ?').run(DAMAGES[damage](record), id);
  }));
  return ids;
}

/** Leaves the record holding the message's `fact` as text that is no record, recording it first: a read as its recipient asks for it, and an undeliverable fact as the forwarder decides one. */
export async function damageFact(board, id, fact, { to }) {
  if (fact === 'read') await board.port().markRead(id, to);
  if (fact === 'undeliverable') await recordedAsDecided(board, [newFact({ fact, about: id, by: to, at: '2026-12-01T10:05:00.000Z', state: 'deaf' })]);
  await editedInRecord(board, (database) => database.prepare('UPDATE facts SET record = ? WHERE about = ? AND kind = ?').run(STORED_TEXT, id.toString(), fact));
}

/**
 * Changes the record as it is, whether a forwarder serves the board or not, and nothing else, in one
 * transaction once no other connection holds the record, however long one does.
 *
 * @param {object} board as `newLocalBoard` makes it
 * @param {(database: object) => void} edit
 * @param {AbortSignal} signal the test's signal, which ends the wait
 */
export async function editedAsItIs(board, edit, signal) {
  const database = new DatabaseSync(boardFolder(board.folder).record, { timeout: 0 });
  try {
    await eventually(signal, () => editedNow(database, edit), Boolean, 'the record is edited, once no other connection holds it');
  } finally {
    database.close();
  }
}

/** @returns {boolean} whether `edit` was made; false, with nothing changed, while another connection holds the record */
function editedNow(database, edit) {
  try {
    inTransaction(database, () => edit(database));
    return true;
  } catch (error) {
    if (!isHeld(error)) throw error;
    return false;
  }
}

/**
 * Changes the record as a hand or another program does, with no forwarder running, and has the next
 * forwarder publish it: the mark is taken away, so every view is written again from the record.
 *
 * @param {object} board as `newLocalBoard` makes it
 * @param {(database: object) => void} edit
 */
export async function editedInRecord(board, edit) {
  const folder = boardFolder(board.folder);
  await board.stop();
  await editedAsItIs(board, edit, NO_CASE);
  await rm(folder.views.mark, { recursive: true });
  await board.start();
  await eventually(NO_CASE, () => readOwnedRecord(folder.views.mark), ({ text }) => text !== undefined, 'the edited record is published');
}
