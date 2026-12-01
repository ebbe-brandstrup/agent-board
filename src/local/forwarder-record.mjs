import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';
import { forwarderRecord, hasLiveForwarder, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';

import { jsonNamesIn, removeIfPresent, textIfPresent, writeInBoard } from './files.mjs';

export { forwarderRecord, hasLiveForwarder, isLive, LIVENESS_FLOOR_MS, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';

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
 * Starts a forwarder's hold on the board: refuses while another forwarder's record is live, removes
 * the expired records it finds, and writes the forwarder's own. Two forwarders that start at once
 * both run, which the board's given identities make harmless.
 *
 * @param {string} folder the board's forwarders folder
 * @param {ForwarderRecord} record the starting forwarder's
 * @param {number} now milliseconds since the epoch
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live
 */
export async function takeForwarderRecord(folder, record, now) {
  const found = await readForwarderRecords(folder);
  if (hasLiveForwarder(found, now)) throw new BoardRefusal('forwarder-running', `a forwarder already runs for this board; its record in ${folder} is live`);
  for (const { holder } of found) await removeIfPresent(fileOf(folder, holder));
  await writeInBoard(path.dirname(folder), fileOf(folder, record.holder), serialiseForwarderRecord(record));
}

/**
 * Renews a running forwarder's own record, from the time at which it writes it. Each forwarder writes
 * only its own record, so a renewal that comes late leaves every other forwarder's as it was.
 *
 * @param {string} folder the board's forwarders folder
 * @param {string} holder the forwarder's token
 * @param {number | undefined} watch the forwarder's interval between passes
 * @param {() => number} clock milliseconds since the epoch
 */
export async function renewForwarderRecord(folder, holder, watch, clock) {
  await writeInBoard(path.dirname(folder), fileOf(folder, holder), serialiseForwarderRecord(forwarderRecord(holder, clock(), watch)));
}

/** Removes a stopping forwarder's own record. */
export async function releaseForwarderRecord(folder, holder) {
  await removeIfPresent(fileOf(folder, holder));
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
