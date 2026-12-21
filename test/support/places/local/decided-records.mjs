import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { readOwnedRecord } from '../../../../src/local/owned-record.mjs';
import { openRecordForWriting } from '../../../../src/local/record-store.mjs';
import { systemTiming } from '../../values/clock.mjs';
import { eventually, NO_CASE } from '../../values/watchdog.mjs';

/**
 * Records `records` on a local board as one decision of its forwarder's, through the record store a
 * forwarder decides on, with the board's forwarders stopped meanwhile, and resolves once the forwarder
 * started again has published it: so a case records a fact no request of a member's asks for, as the
 * forwarder's own rules do.
 *
 * @param {object} board as `newLocalBoard` makes it
 * @param {(import('../../../../src/records.mjs').Post | import('../../../../src/records.mjs').Fact)[]} records
 */
export async function recordedAsDecided(board, records) {
  const folder = boardFolder(board.folder);
  await board.stop();
  const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
  let commit;
  try {
    await record.decide(() => ({ outcome: 'recorded', records }));
    commit = record.commitNumber();
  } finally {
    record.close();
  }
  await board.start();
  await eventually(NO_CASE, () => readOwnedRecord(folder.views.mark), ({ text }) => text !== undefined && JSON.parse(text).commit >= commit, 'the decided records are published');
}
