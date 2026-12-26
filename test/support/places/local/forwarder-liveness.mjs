import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { isLive, readForwarderLease } from '../../../../src/local/forwarder-record.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';

/**
 * The board's forwarder lease where it is live now, as the board itself judges it on the machine's
 * clock, as a list of none or one. Whether a lease has lapsed is a question about the present, so
 * this is the one test module that reads the clock it hands the board; it measures nothing and
 * waits on nothing.
 *
 * @param {string} folder the board's forwarders folder
 * @returns {Promise<object[]>}
 */
export async function liveForwarderRecords(folder) {
  const lease = await readForwarderLease(boardFolder(path.dirname(folder)));
  return isLive(lease, systemClock.now()) ? [lease] : [];
}
