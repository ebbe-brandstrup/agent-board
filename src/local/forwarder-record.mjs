import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';
import { shaped } from '../shape.mjs';
import { jsonNamesIn, removeIfPresent, textIfPresent, writeInBoard } from './files.mjs';

/** The shortest time a forwarder's record stays live after its last pass. */
export const LIVENESS_FLOOR_MS = 2000;

/** How many times a kept record is renewed within the span it stays live. */
const RENEWALS_PER_SPAN = 4;
const RECORD = { holder: 'text', until: 'time' };
const REFUSAL = { code: 'bad-record', what: "a forwarder's record" };

/**
 * @typedef {Readonly<{ holder: string, until: string }>} ForwarderRecord a running forwarder, by a
 *   token of its own, and the time its record lapses unless a later pass renews it
 */

/**
 * One rule says whether a board has a forwarder: each forwarder keeps a record of its own, live
 * while its expiry is in the future, and the board has a forwarder while any record is live. A
 * running forwarder renews its record on a timer of its own (`keepForwarderRecord`), however long a
 * pass takes; a forwarder starts only while no other's is live, and one that stops cleanly removes
 * its own.
 *
 * @param {string} holder the forwarder's token
 * @param {number} now milliseconds since the epoch
 * @param {number} [watch] the forwarder's interval between passes
 * @returns {ForwarderRecord} a record that outlives a few missed renewals
 */
export function forwarderRecord(holder, now, watch = 0) {
  return Object.freeze({ holder, until: new Date(now + livenessSpan(watch)).toISOString() });
}

/** @param {ForwarderRecord} record @returns {string} the text of the forwarder's record file */
export function serialiseForwarderRecord(record) {
  return JSON.stringify(record);
}

/**
 * @param {string} text
 * @returns {ForwarderRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not a record `serialiseForwarderRecord` writes
 */
export function parseForwarderRecord(text) {
  let plain;
  try {
    plain = JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a forwarder's record is JSON: ${error.message}`);
  }
  return Object.freeze(shaped(plain, RECORD, REFUSAL));
}

/**
 * @param {ForwarderRecord | undefined} record
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the record's expiry is still to come
 */
export function isLive(record, now) {
  return record !== undefined && Date.parse(record.until) > now;
}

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
 * @param {ForwarderRecord[]} records
 * @param {number} now milliseconds since the epoch
 * @returns {boolean} whether the board has a forwarder: any record is live
 */
export function hasLiveForwarder(records, now) {
  return records.some((record) => isLive(record, now));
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

/**
 * Renews a running forwarder's own record a few times within each span it stays live, from a timer
 * independent of the forwarder's passes.
 *
 * @param {string} folder the board's forwarders folder
 * @param {string} holder the forwarder's token
 * @param {number | undefined} watch the forwarder's interval between passes
 * @param {() => number} clock milliseconds since the epoch
 * @returns {{ failure: () => Error | undefined, stop: () => Promise<void> }} `failure` is the first
 *   renewal's error, where one failed; `stop` ends the renewals once the one in progress, if any,
 *   has finished
 */
export function keepForwarderRecord(folder, holder, watch, clock) {
  let failed;
  let renewing = Promise.resolve();
  const timer = setInterval(() => {
    renewing = renewing.then(() => renewForwarderRecord(folder, holder, watch, clock)).catch((error) => {
      failed ??= error;
    });
  }, Math.floor(livenessSpan(watch) / RENEWALS_PER_SPAN));
  return {
    failure: () => failed,
    stop: async () => {
      clearInterval(timer);
      await renewing;
    },
  };
}

/** Removes a stopping forwarder's own record. */
export async function releaseForwarderRecord(folder, holder) {
  await removeIfPresent(fileOf(folder, holder));
}

function livenessSpan(watch = 0) {
  return Math.max(LIVENESS_FLOOR_MS, 3 * watch);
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
