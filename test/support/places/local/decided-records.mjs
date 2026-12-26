import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { readOwnedRecord } from '../../../../src/local/owned-record.mjs';
import { openRecordForWriting } from '../../../../src/local/record-store.mjs';
import { localReturnStore } from '../../../../src/local/returning.mjs';
import { localUndeliverableStore } from '../../../../src/local/undeliverable.mjs';
import { memberRecordAsTheForwarderReadsIt } from '../../../../src/local/member-records.mjs';
import { wakeRecordAsRead } from '../../../../src/local/wake-records.mjs';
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
export function recordedAsDecided(board, records) {
  return writtenAsTheForwarder(board, (record) => record.decide(() => ({ outcome: 'recorded', records })));
}

/**
 * Appends undeliverable facts on a local board as its forwarder's pass appends those it decided
 * (`localUndeliverableStore`), the same way.
 *
 * @param {object} board as `newLocalBoard` makes it
 * @param {import('../../../../src/records.mjs').Fact[]} facts
 */
export function undeliverableAppended(board, facts) {
  return writtenAsTheForwarder(board, (record) => localUndeliverableStore({ folder: boardFolder(board.folder), record, sayFault: thrown }).append(facts.map((fact) => ({ fact })), async () => {}));
}

/**
 * Appends returned facts on a local board as its forwarder's pass appends those it decided
 * (`localReturnStore`), the same way.
 *
 * @param {object} board as `newLocalBoard` makes it
 * @param {import('../../../../src/records.mjs').Fact[]} facts
 */
export function returnedAppended(board, facts) {
  return writtenAsTheForwarder(board, (record) => localReturnStore({ record, sayFault: thrown }).append(facts.map((fact) => ({ fact })), async () => {}));
}

const thrown = (at, error) => {
  throw new Error(`${at}: ${error.message}`);
};

/** Does `write` on the board's record, opened as its forwarder opens it, with the board's forwarders stopped meanwhile, and resolves once the forwarder started again has published the record as it then is. */
async function writtenAsTheForwarder(board, write) {
  const folder = boardFolder(board.folder);
  await board.stop();
  const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
  let commit;
  try {
    await write(record);
    commit = record.commitNumber();
  } finally {
    record.close();
  }
  await board.start();
  await eventually(NO_CASE, () => readOwnedRecord(folder.views.mark), ({ text }) => text !== undefined && JSON.parse(text).commit >= commit, 'what was written is published');
}

/**
 * The member's wake record as a local board's forwarder reads it (`wakeRecordAsRead`).
 *
 * @param {object} board as `newLocalBoard` makes it
 * @param {import('../../../../src/member-id.mjs').MemberId} member
 */
export function wakeRecordAsTheForwarderReadsIt(board, member) {
  return wakeRecordAsRead(boardFolder(board.folder), member);
}

/**
 * The member's record as a local board's forwarder reads it (`memberRecordAsTheForwarderReadsIt`):
 * undefined where none is held.
 *
 * @param {string} folder the board's folder
 * @param {import('../../../../src/member-id.mjs').MemberId} member
 * @throws {Error} where what is held cannot be read, saying why
 */
export async function memberRecordOf(folder, member) {
  const read = await memberRecordAsTheForwarderReadsIt(boardFolder(folder), member);
  if ('unreadable' in read) throw new Error(`${member}'s record cannot be read: ${read.unreadable}`);
  return read.record;
}
