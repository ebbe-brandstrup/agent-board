import { requireMemberId } from '../member-id.mjs';
import { memberRecordAsRead, memberRecordOrNone } from '../member-records.mjs';
import { serialiseMemberRecord } from '../member-record.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { textOf } from './stored-messages.mjs';
import { isLive } from './stream-views.mjs';
import { BUCKETS } from './layout.mjs';
import { lastEntryOf, listedEntryOf, writtenOnRevision } from './key-revisions.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * The NATS board's members' records (`member-records.mjs`): each member's record is its key in the
 * `presence` bucket, which every member's credential may read and only the member's may write. A
 * write is the record read, changed and written against the revision it was read at, made again on
 * the record as it then is where the bucket refuses it for another write that came first.
 *
 * The member's own record is also read through a listing of its key, which the bucket's leader
 * answers, so a read after a write sees that write or a later one (`readOwn`); a direct get, as
 * `read` makes, may be answered by a replica of the bucket where it has more than one.
 *
 * A key that holds no record that parses, such as the `{ until }` a heartbeat of an earlier board
 * wrote, or one under headers that cannot be read, is read as none, and a write replaces it.
 *
 * @param {(work: (client: object, ...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<unknown>} as
 *   runs an operation on the port's client, as the adapter runs each of its operations
 * @returns {import('../member-records.mjs').MemberRecordStore} whose `change` and `readOwn` refuse
 *   `not-granted` for a member other than the one whose credential reached the board, before anything
 *   is written or read
 */
export function natsMemberRecords(as) {
  return {
    read: as(readMemberRecord),
    readOwn: as(async (client, member) => {
      requireOwn(client, member, 'read through its leader');
      return recordIn(await listedEntryOf(client, keyOf(member)));
    }),
    change: as((client, member, change) => changed(client, member, change)),
  };
}

/**
 * A member's record as any reader of the `presence` bucket reads it, such as a member.
 *
 * @param {object} client a client that may read the bucket directly
 * @param {import('../member-id.mjs').MemberId} member
 * @returns {Promise<import('../member-record.mjs').MemberRecord | undefined>} undefined where the key
 *   holds no record, or none that can be read
 */
async function readMemberRecord(client, member) {
  const read = await memberRecordAsTheForwarderReadsIt(client, member);
  return 'record' in read ? read.record : undefined;
}

/**
 * A member's record as a reader that says damage reads it, such as the board's forwarder.
 *
 * @param {object} client a client that may read the bucket directly
 * @param {import('../member-id.mjs').MemberId} member
 * @returns {Promise<{ record: import('../member-record.mjs').MemberRecord | undefined } | { unreadable: string }>}
 *   the record, undefined where the key holds none; or why what it holds cannot be read
 */
export async function memberRecordAsTheForwarderReadsIt(client, member) {
  const { bucket, key } = keyOf(requireMemberId(member));
  const entry = await client.get(`KV_${bucket}`, `$KV.${bucket}.${key}`);
  if (entry === undefined || entry === null || !isLive(entry)) return { record: undefined };
  const text = textOf(entry);
  return text === undefined ? { unreadable: "the member's record is held under headers that cannot be read" } : memberRecordAsRead(text);
}

async function changed(client, member, change) {
  requireOwn(client, member, 'write');
  for (;;) {
    const entry = await lastEntryOf(client, keyOf(member));
    const next = await change(recordIn(entry));
    if (next === undefined) return undefined;
    const write = { ...keyOf(member), revision: revisionOf(entry), text: serialiseMemberRecord(next) };
    if (await writtenOnRevision(client, write, async () => writtenIn(await lastEntryOf(client, keyOf(member))))) return next;
  }
}

const keyOf = (member) => ({ bucket: BUCKETS.presence, key: SUBJECTS.memberKey(member) });
const revisionOf = (entry) => entry?.seq ?? 0;
/** What a key's last entry holds; undefined for none, for a key deleted, and for what cannot be read. */
const heldIn = (entry) => (entry !== undefined && entry !== null && isLive(entry) ? textOf(entry) : undefined);
const recordIn = (entry) => memberRecordOrNone(heldIn(entry));
const writtenIn = (entry) => ({ text: heldIn(entry), revision: revisionOf(entry) });

/** @throws {BoardRefusal} `not-granted` where `member` is not the member whose credential the board was reached with */
function requireOwn(client, member, what) {
  if (!requireMemberId(member).equals(client.member)) {
    throw new BoardRefusal('not-granted', `this credential is ${client.member}'s, so it does not ${what} the record of ${member}`);
  }
}
