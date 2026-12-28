import { chmod, mkdir, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { refuseUnlessDefined, userOf } from '../grants.mjs';
import { MemberId } from '../member-id.mjs';
import { boardFolder, modeOf } from './board-folder.mjs';
import { makingRefusal } from './folder-owner.mjs';
import { readGrants } from './grants-folder.mjs';
import { clearStaleTemporaries, isPresent, removeIfPresent, syncFolder } from './files.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { userIdsOf } from './os-users.mjs';

/** Held only by this module, so `ownFoldersOf` is the only way to hold a member's own folders. */
const ALLOWED = Symbol('OwnFolders construction');

/**
 * A member's own folders, its outbox and its state, and the files the board keeps in its state, as
 * a process holds them once the board's rule for them allowed its user (`ownFoldersOf`). Every
 * operation that makes, writes, renames or removes anything in a member's folders takes one of
 * these rather than a path, so none of them runs for a user the rule refuses.
 */
export class OwnFolders {
  constructor(token, folder, member) {
    if (token !== ALLOWED) throw new TypeError("a member's own folders are had only from ownFoldersOf");
    this.root = folder.root;
    this.member = member;
    this.outbox = folder.outbox(member);
    this.state = folder.state(member);
    this.memberRecord = folder.memberRecord(member);
    this.wakes = folder.wakes(member);
    this.turn = folder.turn(member);
    Object.freeze(this);
  }
}

/**
 * The member's own folders, for a process the board's rule allows to touch them: asked once, before
 * anything in them is made, written or removed. The rule is `makingRefusal`: where the member's
 * grants entry names an operating-system user, only a process of that user is allowed, and only
 * while the member's outbox and state folder, where either is there, are that user's. Where the
 * entry names no user, every process is allowed.
 *
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @param {MemberId} member
 * @returns {Promise<OwnFolders>}
 * @throws {import('../refusal.mjs').BoardRefusal} `not-granted` where the user running is not the
 *   member's, or its outbox or state folder is another's; `bad-grants` where the user named is not
 *   on the machine
 */
export async function ownFoldersOf(folder, member) {
  return ownFoldersUnder(folder, member, await trustOf(folder.root, member));
}

/**
 * The member's own folders, as `ownFoldersOf` gives them, for a member the grants define: what gives it
 * messages, as a listen or a listing of an inbox does, is had only by a member the board would also let
 * read them, so a member dropped from the grants is refused as its every request is.
 *
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @param {MemberId} member
 * @returns {Promise<OwnFolders>}
 * @throws {import('../refusal.mjs').BoardRefusal} `not-granted` for a member the grants do not define
 *   (`refuseUnlessDefined`), and as `ownFoldersOf` refuses
 */
export async function definedMembersFolders(folder, member) {
  const trust = await trustOf(folder.root, member);
  refuseUnlessDefined(trust.grants, member);
  return ownFoldersUnder(folder, member, trust);
}

async function ownFoldersUnder(folder, member, trust) {
  const maker = userInfo().uid;
  for (const [owned, what] of [[folder.outbox(member), 'the outbox'], [folder.state(member), 'the state folder']]) {
    const uid = await ownerOf(owned);
    const refusal = makingRefusal({ ...trust, member, maker, existing: uid === undefined ? undefined : { uid, what } });
    if (refusal !== undefined) throw refusal;
  }
  return new OwnFolders(ALLOWED, folder, member);
}

/**
 * @param {unknown} own
 * @returns {OwnFolders} `own`, where `ownFoldersOf` gave it
 * @throws {TypeError} for anything else, such as a path or an object of paths
 */
export function requireOwnFolders(own) {
  if (!(own instanceof OwnFolders)) throw new TypeError("a member's own folders are had only from ownFoldersOf");
  return own;
}

/**
 * Makes a folder inside the member's own folders, and every folder above it, each with the mode
 * `modeOf` gives it. A folder that exists already is left as it is.
 *
 * @param {OwnFolders} own
 * @param {string} folder a folder inside the member's own folders, its outbox or state among them
 * @throws {TypeError} where `own` is not from `ownFoldersOf`, or `folder` is not inside the
 *   member's own folders
 */
export async function makeOwnFolder(own, folder, { sync = syncFolder } = {}) {
  await makeFolders(own.root, requireInside(own, folder), sync);
}

/** The parts of `folder` inside the board folder, where `own` is from `ownFoldersOf` and `folder` is inside its member's folders; a TypeError otherwise. */
function requireInside(own, folder) {
  requireOwnFolders(own);
  const parts = partsInside(own.root, folder);
  if (!own.member.equals(memberWhoseFolderIs(parts))) throw new TypeError(`${folder} is not inside the folders of ${own.member}`);
  return parts;
}

/**
 * The mode of every file a record writer writes: readable by every user, whatever the umask of the
 * process writing it, as members running as distinct users read each other's records and the
 * forwarder's views.
 */
const RECORD_FILE_MODE = 0o644;

/**
 * Who writes a record kept as `owned-record.mjs` keeps it: the folder its writes are staged in, the
 * mode its files take (`RECORD_FILE_MODE`), how it makes the folders its record needs, and how it
 * syncs a folder an entry of its record landed in (`syncFolder` from `files.mjs`, unless a case
 * passes another to observe the syncs). Either a member, in its own folders (`writerInOwnFolders`),
 * or the board's owner, in a board folder that is no member's own (`writerInBoard`). A commit takes
 * one of these rather than a path, so a record is written only by the rule for the folders it is in.
 */
export class RecordWriter {
  constructor(token, staging, makeFolder, syncFolder) {
    if (token !== ALLOWED) throw new TypeError('a record writer is had only from writerInOwnFolders or writerInBoard');
    this.staging = staging;
    this.makeFolder = makeFolder;
    this.syncFolder = syncFolder;
    this.fileMode = RECORD_FILE_MODE;
    Object.freeze(this);
  }
}

/**
 * @param {OwnFolders} own
 * @param {{ syncFolder?: (folder: string) => Promise<void> }} [options]
 * @returns {RecordWriter} the member's writer, staging in its state folder and making folders as `makeOwnFolder` does
 */
export function writerInOwnFolders(own, { syncFolder: sync = syncFolder } = {}) {
  requireOwnFolders(own);
  return new RecordWriter(ALLOWED, own.state, (folder) => makeOwnFolder(own, folder, { sync }), sync);
}

/**
 * @param {string} root the board folder
 * @param {string} staging a folder inside it that is no member's own, where the writes are staged
 * @param {{ syncFolder?: (folder: string) => Promise<void>, makesNoBoard?: boolean }} [options] with
 *   `makesNoBoard`, it makes no folder where the board folder is not there, refusing `no-board`
 * @returns {RecordWriter} the board owner's writer, making folders as `makeBoardFolder` does, so it
 *   refuses a record inside a member's own folders
 */
export function writerInBoard(root, staging, { syncFolder: sync = syncFolder, makesNoBoard = false } = {}) {
  const make = async (folder) => {
    if (makesNoBoard) await requireBoardThere(root);
    await makeBoardFolder(root, folder, { sync });
  };
  return new RecordWriter(ALLOWED, staging, make, sync);
}

/**
 * The board owner's writer of a folder that is made whole, under a name of its own, before it takes
 * its place. It makes each folder in it once: one it has made that is not there any more has been
 * taken away with what was written in it, so it is not made again, and the write fails.
 *
 * @param {string} root the board folder, which it never makes
 * @param {string} made the folder being made, which is no member's own
 * @param {{ staging: string, syncFolder?: (folder: string) => Promise<void> }} options
 * @returns {RecordWriter} whose `makeFolder` rejects with `ENOENT` for a folder it made that was
 *   taken away, and refuses `no-board` where the board folder is not there
 */
export function writerMakingAFolder(root, made, { staging, syncFolder: sync = syncFolder }) {
  const madeAlready = new Set();
  const make = async (folder) => {
    if (madeAlready.has(folder)) {
      await stat(folder);
      return;
    }
    if (folder === made) await requireBoardThere(root);
    else await make(path.dirname(folder));
    await madeOneFolder(folder, modeOf(partsInside(root, folder)));
    await sync(path.dirname(folder));
    madeAlready.add(folder);
  };
  return new RecordWriter(ALLOWED, staging, make, sync);
}

async function requireBoardThere(root) {
  if (!(await isPresent(root))) throw new BoardRefusal('no-board', `the board folder ${root} is not there, as where it was removed, so nothing is written in it`);
}

/**
 * @param {unknown} writer
 * @returns {RecordWriter} `writer`, where `writerInOwnFolders` or `writerInBoard` gave it
 * @throws {TypeError} for anything else
 */
export function requireRecordWriter(writer) {
  if (!(writer instanceof RecordWriter)) throw new TypeError('a record writer is had only from writerInOwnFolders or writerInBoard');
  return writer;
}

/**
 * Removes a file inside the member's own folders, where there is one.
 *
 * @param {OwnFolders} own
 * @param {string} file a file inside the member's own folders
 * @throws {TypeError} as `makeOwnFolder` does, for `own` or for the folder holding `file`
 */
export async function removeInOwnFolder(own, file) {
  requireInside(own, path.dirname(file));
  await removeIfPresent(file);
}

/**
 * Removes the stale temporary files in the member's outbox and state folder, as `clearStaleTemporaries` does.
 *
 * @param {OwnFolders} own
 * @param {number} now milliseconds since the epoch
 * @param {number} staleAfter milliseconds a temporary file lives: the board's `staleWrite` lease
 * @throws {TypeError} where `own` is not from `ownFoldersOf`
 */
export async function clearStaleInOwnFolders(own, now, staleAfter) {
  requireOwnFolders(own);
  await clearStaleTemporaries([own.outbox, own.state], now, staleAfter);
}

/**
 * Makes a folder inside a board folder that is no member's own, and every folder above it, each
 * with the mode `modeOf` gives it: the board folder, the forwarder's folders, and the shared
 * folders holding the members' folders. A folder that exists already is left as it is.
 *
 * @param {string} root the board folder
 * @param {string} folder the folder to make, inside `root` or `root` itself
 * @throws {TypeError} for a folder inside a member's own folders, which only `makeOwnFolder` makes
 */
export async function makeBoardFolder(root, folder, { sync = syncFolder } = {}) {
  const parts = partsInside(root, folder);
  const member = memberWhoseFolderIs(parts);
  if (member !== undefined) throw new TypeError(`${folder} is inside the folders of ${member}, which are made only from ownFoldersOf`);
  await makeFolders(root, parts, sync);
}

/**
 * Makes a board: the board folder and the folders in it that are no member's own, its forwarders,
 * grants and members folders, each as `makeBoardFolder` makes it. A folder that exists already is
 * left as it is, so a board is made by whichever of its forwarder and the command starting one comes
 * to it first. It names no form: it is made in a folder `boardFolderInThisForm` (`folder-opening.mjs`)
 * has opened, which names the form of a new one before anything else of it is made.
 *
 * @param {string} root the board folder
 */
export async function makeBoard(root) {
  const folder = boardFolder(root);
  for (const made of [folder.root, folder.members, folder.grants, folder.forwarders]) await makeBoardFolder(root, made);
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

function partsInside(root, folder) {
  return path.relative(root, folder).split(path.sep).filter(Boolean);
}

/** The member a folder inside its own belongs to, given the folder's parts inside the board folder; undefined for any other folder. */
function memberWhoseFolderIs(parts) {
  const inside = parts.findIndex((part) => part.startsWith('.'));
  return parts[0] === 'members' && inside > 1 ? MemberId.parse(parts.slice(1, inside).join('/')) : undefined;
}

/** Makes each folder of `parts` that is not there, syncing the folder above each one it makes, so the folder made is on disk. */
async function makeFolders(root, parts, sync) {
  await mkdir(path.dirname(root), { recursive: true });
  for (let depth = 0; depth <= parts.length; depth += 1) {
    const folder = path.join(root, ...parts.slice(0, depth));
    if (await madeOneFolder(folder, modeOf(parts.slice(0, depth)))) await sync(path.dirname(folder));
  }
}

async function ownerOf(folder) {
  try {
    return (await stat(folder)).uid;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** @returns {Promise<boolean>} whether it made the folder; false where it was there */
async function madeOneFolder(folder, mode) {
  try {
    await mkdir(folder);
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
  await chmod(folder, mode);
  return true;
}
