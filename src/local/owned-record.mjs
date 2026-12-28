import { link, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';
import { requireRecordWriter } from './board-folders.mjs';
import { isPresent, isUnreadable, regularTextIfPresent, temporaryNameFor, textIfPresent, writeSynced } from './files.mjs';

/** The version folder of a place no commit has landed in: the folder the first version lands in. */
const NO_VERSION_YET = -1;
const VERSION_FOLDER = /^(?:-1|\d+)$/;
const VERSION_FILE = /^(?<version>\d+)\.json$/;
/**
 * How many times a commit tries to make its place, or to land its record, before it is refused.
 * Another writer's commit or a sweep of a crashed write's temporary costs a try or two; a commit
 * that runs out of tries meets a place something other than a writer keeps taking away.
 */
export const MAX_COMMIT_TRIES = 8;
/** What a place reads as where it holds no record. */
const NONE = Object.freeze({ text: undefined, version: -1 });

/**
 * A record one writer's processes write and any process may read, kept at a place in the writer's
 * folders (a member's state folder, or a board folder the board's owner writes), with each write a
 * commit on the version it was changed from. No writer holds
 * anything another process waits on, so a process stopped at any point of a write holds back no
 * reader and no other writer.
 *
 * The place is a folder holding one version folder, named for a version, which holds that version's
 * record and, once a commit lands on it, the next version's. Every commit, the first included, lands
 * by linking its record, written whole beforehand, into the version folder under the next version's
 * name, which only one commit can do. The version folder is then renamed to the next version and its
 * older record removed, by the writer or by the next one to commit, so a version folder's name never
 * comes back and a commit on a version that others have passed over finds no folder to land in.
 *
 * Before its first commit the place is made, holding the empty version folder `-1` that the first
 * version lands in, by renaming a staged folder into a place that is not there or is empty. Making
 * the place lands no record, so a stage swept or emptied as a crashed write's is staged again, and
 * the place is never removed once it holds a version folder.
 *
 * A record is as `readOwnedRecord` reads it: the highest version the place holds.
 */

/**
 * @param {string} place where the record is kept
 * @param {{ afterListingThePlace?: () => Promise<void> }} [options] `afterListingThePlace` runs once
 *   the place is listed, before the version folder is read; a caller passes one only to act as
 *   another process would there
 * @returns {Promise<{ text: string | undefined, version: number, damaged?: string, unreadable?: string }>}
 *   the record's text and its version; no text and version -1 where the place holds no record. A read
 *   made while a write moves the record reads it again. A place this process may not read, or a
 *   version in it, reads as no record, with `unreadable` saying what refused it. A place that reads
 *   the same twice without a whole version, where something other than a write left it so, reads as
 *   no record, with `damaged` saying what it holds; a version that is not a regular file, such as a
 *   named pipe, is such a place, and is answered at once rather than waited on.
 */
export async function readOwnedRecord(place, { afterListingThePlace = async () => {} } = {}) {
  let unsettled;
  for (;;) {
    const seen = await recordOrRefusal(place, afterListingThePlace);
    if (seen.found !== undefined) return seen.found;
    if (seen.state === unsettled) return seen.empty ? NONE : { ...NONE, damaged: seen.state };
    unsettled = seen.state;
  }
}

/**
 * Reads the record as `readOwnedRecord` does, refusing a place that holds no whole version, and one
 * this process may not read where the caller refuses that too. Whoever owns the record decides the
 * second: a record the board owns, which every process may read, is damaged where it cannot be read,
 * while a member may keep its own from others, who then read it as none.
 *
 * @param {string} place where the record is kept
 * @param {{ damaged: (what: string) => Error, unreadable?: (what: string) => Error }} refusals the
 *   error for a place that holds no whole version, and for one this process may not read, each given
 *   a sentence naming the place and what was found; without `unreadable`, such a place reads as no record
 * @returns {Promise<{ text: string | undefined, version: number }>} as `readOwnedRecord` gives it
 * @throws {Error} what `damaged` gives, where `readOwnedRecord` reads the place as `damaged`; what
 *   `unreadable` gives, where it reads it as `unreadable`
 */
export async function readWholeOwnedRecord(place, { damaged: refuseDamaged, unreadable: refuseUnreadable }) {
  const { text, version, damaged, unreadable } = await readOwnedRecord(place);
  if (damaged !== undefined) throw refuseDamaged(`${place} holds no whole version: ${damaged}`);
  if (unreadable !== undefined && refuseUnreadable !== undefined) throw refuseUnreadable(`${place} cannot be read by this process: ${unreadable}`);
  return { text, version };
}

/** What `recordIn` saw of the place, or, where this process may not read it, the record none with what refused it. */
async function recordOrRefusal(place, afterListingThePlace) {
  try {
    return await recordIn(place, afterListingThePlace);
  } catch (error) {
    if (!isUnreadable(error)) throw error;
    return { found: { ...NONE, unreadable: `${error.code} on ${error.path ?? place}` } };
  }
}

/**
 * Commits `text` as the version after `version`, where the record is still at `version`.
 *
 * @param {import('./board-folders.mjs').RecordWriter} writer who writes the record, as
 *   `writerInOwnFolders` or `writerInBoard` gives it: where its writes are staged, and how the
 *   folders the record needs are made
 * @param {string} place where the record is kept, in a folder the writer may make
 * @param {number} version the version `text` was changed from, as `readOwnedRecord` read it; -1 for none
 * @param {string} text
 * @param {() => number} now milliseconds since the epoch, which stamps the write's temporary files
 * @param {{ beforeMakingThePlace?: () => Promise<void>, beforeLanding?: () => Promise<void>, afterLanding?: () => Promise<void> }} [options]
 *   `beforeMakingThePlace` runs once a first commit has staged the place, before each try to make it;
 *   `beforeLanding` once the record is written to its temporary, before each try to land it; and
 *   `afterLanding` once the commit has landed, before the write moves the version folder on. A caller
 *   passes one only to act as another process would there.
 * @returns {Promise<boolean>} true once the commit has landed; false, leaving the record as it was,
 *   where the record is no longer at `version`, or never was
 * @throws {TypeError} where `writer` is not a record writer, or the writer may not make the place's folder
 * @throws {BoardRefusal} `bad-record` where the place could not be made, or the record landed, in
 *   `MAX_COMMIT_TRIES` tries, as where its folder or its written text is taken away at each
 */
export async function commitOwnedRecord(writer, place, version, text, now, { beforeMakingThePlace = async () => {}, beforeLanding = async () => {}, afterLanding = async () => {} } = {}) {
  requireRecordWriter(writer);
  await writer.makeFolder(path.dirname(place));
  await writer.makeFolder(writer.staging);
  if (version === NO_VERSION_YET) await placeMade(writer, place, now, beforeMakingThePlace);
  const landed = await landedOn(writer, place, version, text, now, beforeLanding);
  if (!landed) return false;
  await afterLanding();
  await movedOn(place, version + 1);
  return true;
}

/**
 * Writes `text` as the file `file` once, where no write has: it is written whole to a temporary in
 * the writer's staging folder and linked into place, so a reader finds the whole text or no file,
 * and a file once there is never changed. A second write of the same file leaves the first.
 *
 * @param {import('./board-folders.mjs').RecordWriter} writer as `commitOwnedRecord` takes it
 * @param {string} file in a folder the writer may make
 * @param {string} text
 * @param {() => number} now milliseconds since the epoch, which stamps the write's temporary
 * @param {{ beforeLinking?: () => Promise<void> }} [options] `beforeLinking` runs once the text is
 *   written to its temporary, before each try to link it into place; a test passes it to observe or
 *   to interleave a sweep there
 * @returns {Promise<boolean>} whether this write put the file in place; false where one was there
 * @throws {BoardRefusal} `bad-record` where the text was taken away before each of `MAX_COMMIT_TRIES` tries
 */
export async function writeOnce(writer, file, text, now, { beforeLinking = async () => {} } = {}) {
  requireRecordWriter(writer);
  await writer.makeFolder(path.dirname(file));
  await writer.makeFolder(writer.staging);
  for (let tries = 0; tries < MAX_COMMIT_TRIES; tries += 1) {
    const temporary = path.join(writer.staging, temporaryNameFor(path.basename(file), now()));
    await writeSynced(temporary, text, { mode: writer.fileMode });
    await beforeLinking();
    try {
      await link(temporary, file);
      await writer.syncFolder(path.dirname(file));
      return true;
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      if (!(error?.code === 'ENOENT' && (await textIfPresent(temporary)) === undefined)) throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  }
  throw new BoardRefusal('bad-record', `${file} could not be written in ${MAX_COMMIT_TRIES} tries: its written text was taken away before each`);
}

/**
 * Writes `text` as the file `file`, replacing whatever is there: it is written whole to a temporary
 * in the writer's staging folder and renamed into place, so a reader finds the old file or the new
 * one, whole. Only a file whose every right text is `text`, as a view the record derives, is written
 * this way, so two writers of it at once leave the same file.
 *
 * @param {import('./board-folders.mjs').RecordWriter} writer as `commitOwnedRecord` takes it
 * @param {string} file in a folder the writer may make
 * @param {string} text
 * @param {() => number} now milliseconds since the epoch, which stamps the write's temporary
 */
export async function writeOver(writer, file, text, now) {
  requireRecordWriter(writer);
  await writer.makeFolder(path.dirname(file));
  await writer.makeFolder(writer.staging);
  const temporary = path.join(writer.staging, temporaryNameFor(path.basename(file), now()));
  try {
    await writeSynced(temporary, text, { mode: writer.fileMode });
    await renamedOver(temporary, file);
    await writer.syncFolder(path.dirname(file));
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Renames `from` to `to`, removing first a folder that stands where `to` is to be. */
async function renamedOver(from, to) {
  try {
    await rename(from, to);
  } catch (error) {
    if (!['EISDIR', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(error?.code)) throw error;
    await rm(to, { recursive: true, force: true });
    await rename(from, to);
  }
}

/**
 * The record the place holds, as `found`; or, where it holds none whole at this moment, what was seen
 * of it, as `state`, and whether that was an empty place, which the next first commit makes again.
 */
async function recordIn(place, afterListingThePlace) {
  const folders = await namesIn(place);
  if (folders === undefined) return { found: NONE };
  await afterListingThePlace();
  const folder = highestVersionFolder(folders);
  if (folder === undefined) return { state: `no version folder among [${folders}]`, empty: folders.length === 0 };
  const versions = await namesIn(path.join(place, String(folder)));
  const version = highestVersionFile(versions ?? []);
  if (version === undefined && folder === NO_VERSION_YET && versions !== undefined) return { found: NONE };
  if (version === undefined) return { state: `no version in folder ${folder}: [${versions}]` };
  const read = await regularTextIfPresent(recordFile(place, folder, version));
  if (read === undefined) return { state: `version ${version} gone from folder ${folder}` };
  if (read.notRegular) return { state: `version ${version} in folder ${folder} is not a regular file` };
  return { found: { text: read.text, version } };
}

/**
 * Makes the place, holding the empty version folder the first version lands in, where it is not
 * there or holds nothing: a staged folder is renamed into it, which a place holding anything refuses.
 * A stage swept before the rename is staged again, a folder of the place's taken away before it is
 * made again, and a stage emptied before it leaves an empty place, which is made again, each within
 * the commit's tries.
 */
async function placeMade(writer, place, now, beforeMakingThePlace) {
  for (let tries = 0; ; tries += 1) {
    const held = await namesIn(place);
    if (held !== undefined && held.length > 0) return;
    if (tries === MAX_COMMIT_TRIES) break;
    await writer.makeFolder(path.dirname(place));
    const staged = path.join(writer.staging, temporaryNameFor(path.basename(place), now()));
    await writer.makeFolder(path.join(staged, String(NO_VERSION_YET)));
    await beforeMakingThePlace();
    try {
      await rename(staged, place);
      await writer.syncFolder(place);
      await writer.syncFolder(path.dirname(place));
    } catch (error) {
      await rm(staged, { recursive: true, force: true });
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error?.code)) throw error;
    }
  }
  throw new BoardRefusal('bad-record', `the place ${place} could not be made in ${MAX_COMMIT_TRIES} tries: its folder or the stage it is made from was taken away at each`);
}

/**
 * Links `text` into the folder of `version` as the next version's record, once that folder holds
 * `version` under its own name. A temporary removed as a crashed write's before the link is written
 * again, within the commit's tries.
 */
async function landedOn(writer, place, version, text, now, beforeLanding) {
  await movedTo(place, version);
  for (let tries = 0; tries < MAX_COMMIT_TRIES; tries += 1) {
    const temporary = path.join(writer.staging, temporaryNameFor(path.basename(place), now()));
    await writeSynced(temporary, text, { mode: writer.fileMode });
    await beforeLanding();
    try {
      await link(temporary, recordFile(place, version, version + 1));
      await writer.syncFolder(path.join(place, String(version)));
      return true;
    } catch (error) {
      const temporaryGone = (await textIfPresent(temporary)) === undefined;
      if (!['EEXIST', 'ENOENT'].includes(error?.code)) throw error;
      if (!(error.code === 'ENOENT' && temporaryGone)) return false;
    } finally {
      await rm(temporary, { force: true });
    }
  }
  throw new BoardRefusal('bad-record', `the record at ${place} could not be landed in ${MAX_COMMIT_TRIES} tries: its written text was taken away before each`);
}

/** Moves the version folder on to `version`, then removes the records before it. */
async function movedOn(place, version) {
  await movedTo(place, version);
  const folder = path.join(place, String(version));
  for (const name of (await namesIn(folder)) ?? []) {
    const older = VERSION_FILE.exec(name);
    if (older !== null && Number(older.groups.version) < version) await rm(path.join(folder, name), { force: true });
  }
}

/**
 * Renames the folder of the version before `version` to `version`, where that folder holds
 * `version` already. Once it does, it does for as long as it keeps its name, so the check and the
 * rename cannot be told apart by any other writer; a folder another writer renamed first is left.
 */
async function movedTo(place, version) {
  const before = version - 1;
  if (before < NO_VERSION_YET || !(await isPresent(recordFile(place, before, version)))) return;
  try {
    await rename(path.join(place, String(before)), path.join(place, String(version)));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

/**
 * @param {string} place where a record is kept
 * @returns {string} the file a first commit lands the record in, for a case that places a record by
 *   hand where its writer cannot be had
 */
export function firstRecordFile(place) {
  return recordFile(place, 0, 0);
}

function recordFile(place, folder, version) {
  return path.join(place, String(folder), `${version}.json`);
}

/** @param {string[]} names @returns {number | undefined} the highest version a folder is named for, of those named */
function highestVersionFolder(names) {
  return highestOf(names.filter((name) => VERSION_FOLDER.test(name)).map(Number));
}

/** @param {string[]} names @returns {number | undefined} the highest version a record file is named for, of those named */
function highestVersionFile(names) {
  return highestOf(names.map((name) => VERSION_FILE.exec(name)?.groups.version).filter((version) => version !== undefined).map(Number));
}

function highestOf(numbers) {
  return numbers.length === 0 ? undefined : Math.max(...numbers);
}

async function namesIn(folder) {
  try {
    return await readdir(folder);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error?.code)) return undefined;
    throw error;
  }
}
