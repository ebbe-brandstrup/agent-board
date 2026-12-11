import { stat } from 'node:fs/promises';
import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';
import { forwarderRecord, hasLiveForwarder, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';

import { jsonNamesIn, removeIfPresent, textIfPresent, writeAtomically } from './files.mjs';
import { makeBoardFolder } from './board-folders.mjs';
import { underClaimLock } from './claim-lock.mjs';

/** @typedef {{ holder: string, length: number, pid?: string }} ForwarderLease a forwarder's token, how long its record stays live, and the id of its process */

export { forwarderRecord, hasLiveForwarder, isLive, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';

/**
 * @param {string} folder the board's forwarders folder
 * @returns {Promise<ForwarderRecord[]>} the record of each forwarder that has one there; a file that
 *   is not a record is no forwarder's
 */
export async function readForwarderRecords(folder) {
  const records = await Promise.all((await jsonNamesIn(folder)).map((name) => recordIn(path.join(folder, name))));
  return records.filter((record) => record !== undefined);
}

/**
 * @param {string} folder the board's forwarders folder
 * @param {number} now milliseconds since the epoch
 * @returns {Promise<boolean>} whether any forwarder's record there is live
 */
export async function isForwarderLive(folder, now) {
  return hasLiveForwarder(await readForwarderRecords(folder), now);
}

/**
 * Starts a forwarder's hold on the board: refuses while another forwarder's record is live, removes
 * the lapsed records it finds, and writes the forwarder's own, all while holding the claim lock, so
 * of forwarders that start at once one holds the board and the others are refused. It makes the
 * forwarders folder, and the board folder above it, where they are not there yet, as for a forwarder
 * that is the first to run on a new board.
 *
 * @param {string} folder the board's forwarders folder
 * @param {ForwarderLease} lease the starting forwarder's
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal }} options the clock
 *   the wait for the claim lock runs on, and the signal that ends it
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live, and nothing
 *   is written; an `AbortError` once `signal` aborts while the claim lock is waited for
 */
export async function takeForwarderRecord(folder, lease, { clock, signal }) {
  await makeBoardFolder(path.dirname(folder), folder);
  await underClaimLock(folder, { clock, signal }, async () => {
    await removeLapsedWhereNoOtherIsLive(folder, lease, clock);
    await writeAtomically(fileOf(folder, lease.holder), recordText(lease, clock), clock.now);
  });
}

/**
 * Writes a running forwarder's own record again, which renews it, while holding the claim lock and
 * where no other forwarder's record is live, removing the lapsed records it finds. It renews only a
 * record that is there: it makes no folder, so a forwarder whose board folder was removed, or whose
 * record was removed while it ran, does not make the board again, and ends.
 *
 * @param {string} folder the board's forwarders folder
 * @param {ForwarderLease} lease the forwarder's
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal }} options the clock
 *   the wait for the claim lock runs on, and the signal that ends it
 * @throws {BoardRefusal} `forwarder-running` where another forwarder's record is live, which has
 *   taken over from this one; `no-board` where the forwarder's own record, or the forwarders folder
 *   holding it, is not there; and in either case nothing is written. An `AbortError` once `signal`
 *   aborts while the claim lock is waited for
 */
export async function renewForwarderRecord(folder, lease, { clock, signal }) {
  if (!(await isThere(folder))) throw goneRefusal(folder);
  await underClaimLock(folder, { clock, signal }, async () => {
    await removeLapsedWhereNoOtherIsLive(folder, lease, clock);
    if (!(await isThere(fileOf(folder, lease.holder)))) throw goneRefusal(folder);
    await writeAtomically(fileOf(folder, lease.holder), recordText(lease, clock), clock.now);
  });
}

/** Removes the other forwarders' records, all lapsed, where none of them is live; run holding the claim lock. */
async function removeLapsedWhereNoOtherIsLive(folder, lease, clock) {
  const others = (await readForwarderRecords(folder)).filter(({ holder }) => holder !== lease.holder);
  if (hasLiveForwarder(others, clock.now())) throw runningRefusal(folder);
  for (const { holder } of others) await removeIfPresent(fileOf(folder, holder));
}

async function isThere(file) {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/** Removes a stopping forwarder's own record. */
export async function releaseForwarderRecord(folder, holder) {
  await removeIfPresent(fileOf(folder, holder));
}

function recordText({ holder, length, pid }, clock) {
  return serialiseForwarderRecord(forwarderRecord(holder, clock.now(), length, pid));
}

function runningRefusal(folder) {
  return new BoardRefusal('forwarder-running', `a forwarder already runs for this board; its record in ${folder} is live`);
}

function goneRefusal(folder) {
  return new BoardRefusal('no-board', `this forwarder's record in ${folder} is not there, as where the board folder was removed, so it ends rather than make the board again`);
}

function fileOf(folder, holder) {
  return path.join(folder, `${holder}.json`);
}

async function recordIn(file) {
  const text = await textIfPresent(file);
  if (text === undefined) return undefined;
  try {
    return parseForwarderRecord(text);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}
