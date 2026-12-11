import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';
import { forwarderRecord, hasLiveForwarder, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';

import { jsonNamesIn, removeIfPresent, textIfPresent } from './files.mjs';
import { makeBoardFolder, writeInBoard } from './board-folders.mjs';
import { underClaimLock } from './claim-lock.mjs';

/** @typedef {{ holder: string, length: number }} ForwarderLease a forwarder's token and how long its record stays live */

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
 * the expired records it finds, and writes the forwarder's own, all while holding the claim lock, so
 * of forwarders that start at once one holds the board and the others are refused.
 *
 * @param {string} folder the board's forwarders folder
 * @param {ForwarderLease} lease the starting forwarder's
 * @param {{ clock: import('../system-clock.mjs').Clock }} options
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live
 */
export async function takeForwarderRecord(folder, lease, { clock }) {
  await underLock(folder, { clock }, async () => {
    const found = await readForwarderRecords(folder);
    if (hasLiveForwarder(found, clock.now())) throw runningRefusal(folder);
    for (const { holder } of found) await removeIfPresent(fileOf(folder, holder));
    await writeOwn(folder, lease, clock.now);
  });
}

/**
 * Writes a running forwarder's own record again, which renews it, while holding the claim lock and
 * where no other forwarder's record is live.
 *
 * @param {string} folder the board's forwarders folder
 * @param {ForwarderLease} lease the forwarder's
 * @param {{ clock: import('../system-clock.mjs').Clock, signal?: AbortSignal }} options
 * @throws {BoardRefusal} `forwarder-running` where another forwarder's record is live, which has
 *   taken over from this one, and nothing is written
 */
export async function renewForwarderRecord(folder, lease, { clock, signal }) {
  await underLock(folder, { clock, signal }, async () => {
    const others = (await readForwarderRecords(folder)).filter(({ holder }) => holder !== lease.holder);
    if (hasLiveForwarder(others, clock.now())) throw runningRefusal(folder);
    await writeOwn(folder, lease, clock.now);
  });
}

/** Runs `work`, a write of a lease record, holding the board's claim lock (`underClaimLock`), whose file lives in the forwarders folder, made here where it is not yet. */
async function underLock(folder, options, work) {
  await makeBoardFolder(path.dirname(folder), folder);
  return underClaimLock(folder, options, work);
}

/** Removes a stopping forwarder's own record. */
export async function releaseForwarderRecord(folder, holder) {
  await removeIfPresent(fileOf(folder, holder));
}

async function writeOwn(folder, { holder, length }, now) {
  await writeInBoard(path.dirname(folder), fileOf(folder, holder), serialiseForwarderRecord(forwarderRecord(holder, now(), length)), now);
}

function runningRefusal(folder) {
  return new BoardRefusal('forwarder-running', `a forwarder already runs for this board; its record in ${folder} is live`);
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
