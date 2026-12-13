import { link, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { requireRecordWriter } from './board-folders.mjs';
import { temporaryNameFor, textIfPresent, unlessUnreadable, writeSynced } from './files.mjs';

/** The version folder of a place no commit has landed in: the folder the first version lands in. */
const NO_VERSION_YET = -1;
const VERSION_FOLDER = /^(?:-1|\d+)$/;
const VERSION_FILE = /^(?<version>\d+)\.json$/;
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
 * @returns {Promise<{ text: string | undefined, version: number, damaged?: string }>} the record's
 *   text and its version; no text and version -1 where the place holds no record or cannot be read by
 *   this process. A read made while a write moves the record reads it again. A place that reads the
 *   same twice without a whole version, where something other than a write left it so, reads as no
 *   record, with `damaged` saying what it holds.
 */
export async function readOwnedRecord(place, { afterListingThePlace = async () => {} } = {}) {
  let unsettled;
  for (;;) {
    const seen = await unlessUnreadable(() => recordIn(place, afterListingThePlace), { found: NONE });
    if (seen.found !== undefined) return seen.found;
    if (seen.state === unsettled) return seen.empty ? NONE : { ...NONE, damaged: seen.state };
    unsettled = seen.state;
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
  const text = await textIfPresent(recordFile(place, folder, version));
  return text === undefined ? { state: `version ${version} gone from folder ${folder}` } : { found: { text, version } };
}

/**
 * Makes the place, holding the empty version folder the first version lands in, where it is not
 * there or holds nothing: a staged folder is renamed into it, which a place holding anything refuses.
 * A stage swept before the rename is staged again, and a stage emptied before it leaves an empty
 * place, which is made again.
 */
async function placeMade(writer, place, now, beforeMakingThePlace) {
  for (;;) {
    const held = await namesIn(place);
    if (held !== undefined && held.length > 0) return;
    const staged = path.join(writer.staging, temporaryNameFor(path.basename(place), now()));
    await writer.makeFolder(path.join(staged, String(NO_VERSION_YET)));
    await beforeMakingThePlace();
    try {
      await rename(staged, place);
    } catch (error) {
      await rm(staged, { recursive: true, force: true });
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error?.code)) throw error;
    }
  }
}

/**
 * Links `text` into the folder of `version` as the next version's record, once that folder holds
 * `version` under its own name. A temporary removed as a crashed write's before the link is written
 * again.
 */
async function landedOn(writer, place, version, text, now, beforeLanding) {
  await movedTo(place, version);
  for (;;) {
    const temporary = path.join(writer.staging, temporaryNameFor(path.basename(place), now()));
    await writeSynced(temporary, text);
    await beforeLanding();
    try {
      await link(temporary, recordFile(place, version, version + 1));
      return true;
    } catch (error) {
      const temporaryGone = (await textIfPresent(temporary)) === undefined;
      if (!['EEXIST', 'ENOENT'].includes(error?.code)) throw error;
      if (!(error.code === 'ENOENT' && temporaryGone)) return false;
    } finally {
      await rm(temporary, { force: true });
    }
  }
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
  if (before < NO_VERSION_YET || (await textIfPresent(recordFile(place, before, version))) === undefined) return;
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
