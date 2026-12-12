import { isLive, readForwarderRecords } from '../../../../src/local/forwarder-record.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';

/**
 * The forwarder records in a board's forwarders folder that are live now, as the board itself
 * judges them on the machine's clock. Whether a record has lapsed is a question about the present,
 * so this is the one test module that reads the clock it hands the board; it measures nothing and
 * waits on nothing.
 *
 * @param {string} folder the board's forwarders folder
 * @returns {Promise<object[]>}
 */
export async function liveForwarderRecords(folder) {
  const now = systemClock.now();
  return (await readForwarderRecords(folder)).filter((record) => isLive(record, now));
}
