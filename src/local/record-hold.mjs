import { HELD_CODES } from './sqlite.mjs';

/** Whether an error says another connection holds the record now, which a writer waits out. */
export const isHeld = (error) => HELD_CODES.includes(error?.errcode);

/**
 * A record that cannot be read or written now, because another connection holds it, as a forwarder
 * stopped part way through a commit does.
 */
export class RecordUnavailable extends Error {
  constructor(cause) {
    super(`the board's record is not available now: ${cause.message}`, { cause });
    this.name = 'RecordUnavailable';
  }
}

/** Whether an error is the record's own, as one another connection holds or whose file is damaged, rather than a fault in the board's code. */
export const isOfTheRecord = (error) => error instanceof RecordUnavailable || error?.code === 'ERR_SQLITE_ERROR';

/** @returns what `work` gives; throws `RecordUnavailable` where it fails for another connection holding the record, and any other failure as it is */
export function orUnavailable(work) {
  try {
    return work();
  } catch (error) {
    if (isHeld(error)) throw new RecordUnavailable(error);
    throw error;
  }
}

/** Does `work` in a transaction that holds the record for writing, undone unless `work` commits it. */
export async function whileHeld(database, work) {
  orUnavailable(() => database.exec('BEGIN IMMEDIATE'));
  try {
    return await work();
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
  }
}

/** Does `work`, which waits on nothing, in one transaction, committed once it returns and undone where it throws. */
export function inTransaction(database, work) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
