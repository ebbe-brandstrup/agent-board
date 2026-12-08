import { chmod, mkdir, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { userOf } from '../grants.mjs';
import { MemberId } from '../member-id.mjs';
import { modeOf } from './board-folder.mjs';
import { makingRefusal } from './folder-owner.mjs';
import { readGrants } from './grants-folder.mjs';
import { writeAtomically } from './files.mjs';
import { userIdsOf } from './os-users.mjs';

/**
 * Makes a folder inside a board folder, and every folder above it, each with the mode `modeOf`
 * gives it. A folder that exists already is left as it is.
 *
 * This is the one place a member's folders are made, so the rule for them holds for every command
 * that makes one: a folder inside a member's own (its outbox and state) is made only by the user
 * the member's grants entry names, and is refused, before anything is made, for any other user
 * and where the member's folder there already is another user's. Where the entry names no user,
 * any user's process makes them.
 *
 * @param {string} root the board folder
 * @param {string} folder the folder to make, inside `root` or `root` itself
 * @throws {import('../refusal.mjs').BoardRefusal} `not-granted` where the user running is not the
 *   member's, or its folder is another's; `bad-grants` where the user named is not on the machine
 */
export async function makeBoardFolder(root, folder) {
  const parts = path.relative(root, folder).split(path.sep).filter(Boolean);
  await refuseUnlessMembersUser(root, parts);
  await mkdir(path.dirname(root), { recursive: true });
  for (let depth = 0; depth <= parts.length; depth += 1) await makeOneFolder(path.join(root, ...parts.slice(0, depth)), modeOf(parts.slice(0, depth)));
}

/** Writes a file atomically inside a board folder, making its folders with their modes first; `now` is as `writeAtomically` takes it. */
export async function writeInBoard(root, file, text, now) {
  await makeBoardFolder(root, path.dirname(file));
  await writeAtomically(file, text, now);
}

/** The member a folder inside its own belongs to, given the folder's parts inside the board folder; undefined for any other folder. */
function memberWhoseFolderIs(parts) {
  const inside = parts.findIndex((part) => part.startsWith('.'));
  return parts[0] === 'members' && inside > 1 ? MemberId.parse(parts.slice(1, inside).join('/')) : undefined;
}

/**
 * What the board's rule for a member's folders needs of the grants: the grants as they stand, and
 * the user id of the user the member's entry names, where it names one and the machine has it.
 *
 * @param {string} root the board folder
 * @param {import('../member-id.mjs').MemberId} member
 * @returns {Promise<{ grants: import('../grants.mjs').Grants, userIds: Map<string, number> }>} as
 *   `membersFolderRefusal` takes them
 */
export async function trustOf(root, member) {
  const grants = await readGrants(path.join(root, 'grants'));
  const user = userOf(grants, member);
  return { grants, userIds: userIdsOf(user === undefined ? [] : [user]) };
}

async function refuseUnlessMembersUser(root, parts) {
  const member = memberWhoseFolderIs(parts);
  if (member === undefined) return;
  const owned = path.join(root, ...parts.slice(0, parts.findIndex((part) => part.startsWith('.')) + 1));
  const uid = await ownerOf(owned);
  const existing = uid === undefined ? undefined : { uid, what: path.basename(owned) === '.outbox' ? 'the outbox' : 'the state folder' };
  const refusal = makingRefusal({ ...(await trustOf(root, member)), member, maker: userInfo().uid, existing });
  if (refusal !== undefined) throw refusal;
}

async function ownerOf(folder) {
  try {
    return (await stat(folder)).uid;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function makeOneFolder(folder, mode) {
  try {
    await mkdir(folder);
  } catch (error) {
    if (error?.code === 'EEXIST') return;
    throw error;
  }
  await chmod(folder, mode);
}
