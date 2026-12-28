import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { writerInBoard } from '../../../../src/local/board-folders.mjs';
import { isLive, parseForwarderRecord, readForwarderLease, serialiseForwarderRecord } from '../../../../src/local/forwarder-record.mjs';
import { commitOwnedRecord, readOwnedRecord } from '../../../../src/local/owned-record.mjs';
import { leaseUntil } from '../../../../src/lease.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';

/**
 * The board's forwarder lease where it is live now, as the board itself judges it on the machine's
 * clock, as a list of none or one. Whether a lease has lapsed is a question about the present, so
 * this module reads the clock it hands the board; it measures nothing and waits on nothing.
 *
 * @param {string} folder the board's forwarders folder
 * @returns {Promise<object[]>}
 */
export async function liveForwarderRecords(folder) {
  const lease = await readForwarderLease(boardFolder(path.dirname(folder)));
  return isLive(lease, systemClock.now()) ? [lease] : [];
}

/**
 * Has the board's forwarder lease lapse now, for a case whose forwarder is stopped or killed: the lease
 * is written again as it stands, its expiry come, as a version after the one its holder landed. The next
 * claim takes over from it exactly as from a lease that lapsed by itself, and the holder, resumed, finds
 * its next renewal passed over. So the case says when a stopped forwarder has lapsed, however long the
 * lease is and however slow the machine.
 *
 * @param {string} root the board folder
 * @throws {Error} where another write of the lease landed first, as its holder's would were it still running
 */
export async function lapseForwarderLease(root) {
  const folder = boardFolder(root);
  const { text, version } = await readOwnedRecord(folder.forwarderLease);
  const lapsed = { ...parseForwarderRecord(text), until: leaseUntil(systemClock.now(), 0) };
  const landed = await commitOwnedRecord(writerInBoard(folder.root, folder.forwarders), folder.forwarderLease, version, serialiseForwarderRecord(lapsed), systemClock.now);
  if (!landed) throw new Error('the forwarder lease was written while the case had it lapse, so its holder is not stopped');
}
