import { stat } from 'node:fs/promises';
import { trustOf } from './board-folders.mjs';
import { membersFolderRefusal } from './folder-owner.mjs';

/**
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @param {import('../member-id.mjs').MemberId} member
 * @returns {Promise<import('../refusal.mjs').BoardRefusal | undefined>} why the member's state folder
 *   is not the member's, as `membersFolderRefusal` judges it, or undefined where it is
 */
export async function stateFolderRefusal(folder, member) {
  const uid = (await stat(folder.state(member))).uid;
  return membersFolderRefusal({ ...(await trustOf(folder.root, member)), member, uid, what: 'the state folder' });
}
