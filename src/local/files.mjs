import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

const TEMPORARY = /^\..+\.(?<time>\d+)-[0-9a-f]+\.tmp$/;

/**
 * @param {string} name the file a write is for
 * @param {number} now milliseconds since the epoch
 * @returns {string} a name for the write's temporary file in the same folder, which carries the time
 *   it was made and which no listing of the folder's files reports
 */
export function temporaryNameFor(name, now) {
  return `.${name}.${now}-${randomBytes(6).toString('hex')}.tmp`;
}

/**
 * @param {string} name a file's name
 * @param {number} now milliseconds since the epoch
 * @param {number} staleAfter milliseconds a temporary file lives before it is taken for a crashed
 *   write's: the board's `staleWrite` lease
 * @returns {boolean} whether it is a temporary file `temporaryNameFor` named more than `staleAfter`
 *   before `now`, which no write still in progress holds
 */
export function isStaleTemporary(name, now, staleAfter) {
  const time = TEMPORARY.exec(name)?.groups.time;
  return time !== undefined && now - Number(time) > staleAfter;
}

/**
 * Removes the stale temporary files in each folder, and the stale temporary folders a record's first
 * commit stages (`owned-record.mjs`), as the folder's owner does when it starts. A write that is
 * slower than the lease finds its temporary gone, and writes again.
 *
 * @param {string[]} folders
 * @param {number} now milliseconds since the epoch
 * @param {number} staleAfter milliseconds a temporary file lives: the board's `staleWrite` lease
 */
export async function clearStaleTemporaries(folders, now, staleAfter) {
  for (const folder of folders) {
    const names = await ifPresent(() => readdir(folder), []);
    for (const name of names.filter((each) => isStaleTemporary(each, now, staleAfter))) await rm(path.join(folder, name), { recursive: true, force: true });
  }
}

/**
 * Writes a file that others read, so a reader sees either no file or the whole text: the text goes
 * to a temporary file in the same folder, is synced, and is renamed into place. The folder must
 * exist. A write that took longer than the staleness lease finds its temporary removed as a crashed
 * write's; it writes again under a new one, which leaves the file the same.
 *
 * @param {string} file
 * @param {string} text
 * @param {() => number} now milliseconds since the epoch, which stamps each temporary file
 * @param {{ beforeRename?: (temporary: string) => Promise<void> }} [options] `beforeRename` runs
 *   once the temporary is written; a caller passes one only to act as another process would there
 */
export async function writeAtomically(file, text, now, { beforeRename = async () => {} } = {}) {
  await placedFromTemporary(
    async () => {
      const temporary = path.join(path.dirname(file), temporaryNameFor(path.basename(file), now()));
      await writeSynced(temporary, text);
      return temporary;
    },
    async (temporary) => {
      await beforeRename(temporary);
      await rename(temporary, file);
    },
  );
}

/**
 * Writes a file in two steps, again where the second finds the first's temporary file gone: a
 * temporary a command left for longer than the staleness lease is removed as a crashed write's
 * (`clearStaleTemporaries`), which a write that is merely slow then meets. The write is the same
 * file under a new temporary name, so doing it twice leaves what doing it once does.
 *
 * @param {() => Promise<string>} stage writes a temporary file and resolves to its path
 * @param {(temporary: string) => Promise<void>} place puts the temporary file in its place
 */
export async function placedFromTemporary(stage, place) {
  for (;;) {
    const temporary = await stage();
    try {
      await place(temporary);
      return;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
}

/**
 * Syncs a folder, so every entry made, linked or renamed into it before the call is on disk once it
 * returns. A file's own sync does not make its name in its folder durable; this does.
 *
 * @param {string} folder
 */
export async function syncFolder(folder) {
  const handle = await open(folder, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Creates a file that must not exist yet and returns once its text is synced to disk.
 *
 * @param {{ mode?: number }} [options] `mode`, where given, is the file's mode whatever the umask;
 *   without it the file takes the mode the umask leaves
 */
export async function writeSynced(file, text, { mode } = {}) {
  const handle = await open(file, 'wx');
  try {
    if (mode !== undefined) await handle.chmod(mode);
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** @param {string} file @returns {Promise<string | undefined>} the file's text, or undefined where there is no file */
export async function textIfPresent(file) {
  return ifPresent(() => readFile(file, 'utf8'), undefined);
}

/**
 * Reads a file only where it is a regular file, opened without waiting and without following a
 * symbolic link, so a named pipe or a device put in its place is answered at once rather than waited
 * on for a writer that may never come.
 *
 * @param {string} file
 * @returns {Promise<{ text: string } | { notRegular: true } | undefined>} its text; that it is not a
 *   regular file; or undefined where there is no file
 * @throws any other error of the file system
 */
export async function regularTextIfPresent(file) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    if (error?.code === 'ELOOP') return { notRegular: true };
    throw error;
  }
  try {
    return (await handle.stat()).isFile() ? { text: await handle.readFile('utf8') } : { notRegular: true };
  } finally {
    await handle.close();
  }
}

/** @param {string} file @returns {Promise<boolean>} whether anything is at `file`, not following a symbolic link and opening nothing */
export async function isPresent(file) {
  return ifPresent(async () => {
    await lstat(file);
    return true;
  }, false);
}

/** @param {string} file @returns {Promise<boolean>} whether `file` is there and holds any bytes, opening nothing */
export async function holdsBytes(file) {
  return ifPresent(async () => (await lstat(file)).size > 0, false);
}

/**
 * The error codes of a file or folder its owner has made unreadable to others, or replaced with a
 * symbolic link where one is not followed (`ELOOP`, and `EMLINK` on some systems).
 */
const UNREADABLE_CODES = new Set(['EACCES', 'EPERM', 'ELOOP', 'EMLINK']);

/**
 * Takes a request file from a member's folder: only a regular file, reached without following a
 * symbolic link and owned by the user that owns the folder, so the forwarder never reads through a
 * member's file what that member could not read itself. The checks are made on the opened file, so a
 * file swapped in after the folder was listed is judged as it is.
 *
 * @param {string} file
 * @param {{ owner: number, maxBytes: number, body: boolean }} expected the user id that must own the
 *   file, the most it can legally hold, and whether its text is wanted
 * @returns {Promise<{ text?: string } | { unreadable: string } | undefined>} its text where wanted, or
 *   nothing more where not; or why it cannot be taken; or undefined where there is no file
 * @throws any other error of the file system
 */
export async function takeMembersFile(file, { owner, maxBytes, body }) {
  const handle = await unlessUnreadable(() => ifPresent(() => open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK), undefined), UNTAKEN);
  if (handle === undefined) return undefined;
  if (handle === UNTAKEN) return { unreadable: 'it is not a regular file its member owns and the board can read' };
  try {
    const status = await handle.stat();
    if (!status.isFile()) return { unreadable: 'it is not a regular file' };
    if (status.uid !== owner) return { unreadable: 'its file is owned by another user than the folder it is in' };
    if (status.size > maxBytes) return { unreadable: `its file is ${status.size} bytes, more than any request holds` };
    return body ? { text: await handle.readFile('utf8') } : {};
  } finally {
    await handle.close();
  }
}

const UNTAKEN = Symbol('a file that cannot be taken');

/**
 * @param {() => Promise<T>} read a read of a file or folder another user owns
 * @param {T} unreadable what to answer where its owner has made it unreadable
 * @returns {Promise<T>}
 * @template T
 */
export async function unlessUnreadable(read, unreadable) {
  try {
    return await read();
  } catch (error) {
    if (isUnreadable(error)) return unreadable;
    throw error;
  }
}

/** @param {unknown} error @returns {boolean} whether it is the error of a file or folder this process may not read (`UNREADABLE_CODES`) */
export function isUnreadable(error) {
  return UNREADABLE_CODES.has(error?.code);
}

/**
 * @param {string} folder
 * @returns {Promise<import('node:fs').Dirent[]>} the folder's entries, leaving out temporary files;
 *   none where there is no folder
 */
export async function entriesIn(folder) {
  const entries = await ifPresent(() => readdir(folder, { withFileTypes: true }), []);
  return entries.filter(({ name }) => !name.endsWith('.tmp'));
}

/** @param {string} folder @returns {Promise<string[]>} the names of the folder's `.json` files, sorted */
export async function jsonNamesIn(folder) {
  return (await entriesIn(folder)).filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.')).map(({ name }) => name).sort();
}

/** @param {string} file removes the file where there is one */
export async function removeIfPresent(file) {
  await rm(file, { force: true });
}

async function ifPresent(read, absent) {
  try {
    return await read();
  } catch (error) {
    if (error?.code === 'ENOENT') return absent;
    throw error;
  }
}
