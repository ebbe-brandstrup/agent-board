import { serialiseMemberRecord } from '../member-record.mjs';
import { memberRecordAsRead, memberRecordOrNone } from '../member-records.mjs';
import { ownFoldersOf, writerInOwnFolders } from './board-folders.mjs';
import { commitOwnedRecord, readOwnedRecord, readWholeOwnedRecord } from './owned-record.mjs';
import { stateFolderRefusal } from './state-folder.mjs';
import { BoardRefusal } from '../refusal.mjs';

/**
 * The local board's members' records (`member-records.mjs`): each member's record is kept in its
 * state folder as `owned-record.mjs` keeps a record, which every user may read and only the member
 * writes. A write is the record read, changed and committed on the version it was read at, read and
 * changed again where another write landed first, so of writes made at once each is made on the
 * record the one before it wrote. No reader or writer waits for another, so a member process
 * stopped part way through a write holds back none of the member's other writers. A reader sees the
 * record before a write or after it.
 *
 * A change that gives the record it was given, as for an event the record leaves out, writes
 * nothing where the record is still at the version it was read at, and is made again otherwise. A
 * record is taken only from a state folder that is the member's; one that does not parse is read as
 * none, and a write changes it as none. A place something other than a write left without a whole
 * version is read as no record, and a write of it is refused. Every read is of the record's files
 * as the last write left them, so `readOwn` is `read`.
 *
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @param {import('../timing.mjs').Timing} timing the clock that stamps the writes' temporary files
 * @returns {import('../member-records.mjs').MemberRecordStore} whose `change` refuses `not-granted`
 *   or `bad-grants` as `ownFoldersOf` does, before anything in the member's folders is touched, and
 *   `bad-record` where the record's place holds no whole version (`readWholeOwnedRecord`)
 */
export function localMemberRecords(folder, { clock }) {
  const read = async (member) => memberRecordOrNone(await membersRecordText(folder, member));
  return {
    read,
    readOwn: read,
    change: async (member, change) => {
      const own = await ownFoldersOf(folder, member);
      for (;;) {
        const { text, version } = await readWholeOwnedRecord(own.memberRecord, { damaged: unwritable });
        const found = memberRecordOrNone(text);
        const changed = await change(found);
        if (changed === undefined) return undefined;
        const kept = changed === found ? await stillAt(own.memberRecord, version) : await commitOwnedRecord(writerInOwnFolders(own), own.memberRecord, version, serialiseMemberRecord(changed), clock.now);
        if (kept) return changed;
      }
    },
  };
}

/** The member's record's text, where it can be read and the state folder is the member's; undefined otherwise. */
/**
 * The member's record as a reader that writes nothing and says damage reads it, such as the board's
 * forwarder: a record is taken only from a state folder that is the member's, as every read takes it.
 *
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @param {import('../member-id.mjs').MemberId} member
 * @returns {Promise<{ record: import('../member-record.mjs').MemberRecord | undefined } | { unreadable: string }>}
 *   the record, undefined where none is held; or why what is held cannot be read: its place holds no
 *   whole version, may not be read, or holds text that is no record, or the state folder is not the
 *   member's
 */
export async function memberRecordAsTheForwarderReadsIt(folder, member) {
  const { text, damaged, unreadable } = await readOwnedRecord(folder.memberRecord(member));
  const why = damaged ?? unreadable;
  if (why !== undefined) return { unreadable: `the member's record ${why}` };
  if (text === undefined) return { record: undefined };
  const refusal = await stateFolderRefusal(folder, member);
  return refusal === undefined ? memberRecordAsRead(text) : { unreadable: refusal.message };
}

async function membersRecordText(folder, member) {
  const { text } = await readOwnedRecord(folder.memberRecord(member));
  if (text === undefined) return undefined;
  return (await stateFolderRefusal(folder, member)) === undefined ? text : undefined;
}

function unwritable(what) {
  return new BoardRefusal('bad-record', `the member's record cannot be written: ${what}`);
}

async function stillAt(place, version) {
  return (await readOwnedRecord(place)).version === version;
}

