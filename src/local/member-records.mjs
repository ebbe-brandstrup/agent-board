import { serialiseMemberRecord } from '../member-record.mjs';
import { memberRecordOrNone } from '../member-records.mjs';
import { ownFoldersOf, writeInOwnFolder } from './board-folders.mjs';
import { textIfPresent } from './files.mjs';
import { membersStateText } from './state-folder.mjs';
import { whileWriterLockHeld } from './writer-lock.mjs';

/**
 * The local board's members' records (`member-records.mjs`): each member's record is a file in its
 * state folder, which every user may read and only the member writes. A write is the record read,
 * changed and written whole by renaming, under the member's writer lock (`whileWriterLockHeld`),
 * so of writes made at once each is made on the record the one before it wrote. A reader never
 * waits for a writer, and sees the record before a write or after it.
 *
 * A change that gives the record it was given, as for an event the record leaves out, writes
 * nothing, since the lock already made the read the latest. A record is taken only from a state
 * folder that is the member's; one that does not parse is read as none, and a write changes it as
 * none.
 *
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @param {import('../timing.mjs').Timing} timing the clock the writes wait on and stamp their temporary files with
 * @returns {import('../member-records.mjs').MemberRecordStore} whose `change` refuses `not-granted`
 *   or `bad-grants` as `ownFoldersOf` does, before anything in the member's folders is touched
 */
export function localMemberRecords(folder, { clock }) {
  return {
    read: async (member) => memberRecordOrNone(await membersStateText(folder, member, folder.memberRecord(member))),
    change: async (member, change) => {
      const own = await ownFoldersOf(folder, member);
      return whileWriterLockHeld(own, { clock }, async () => {
        const found = memberRecordOrNone(await textIfPresent(own.memberRecord));
        const changed = await change(found);
        if (changed !== undefined && changed !== found) await writeInOwnFolder(own, own.memberRecord, serialiseMemberRecord(changed), clock.now);
        return changed;
      });
    },
  };
}

