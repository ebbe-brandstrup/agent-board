import { requireMemberId } from '../member-id.mjs';
import { memberRecordOrNone } from '../member-records.mjs';
import { serialiseMemberRecord } from '../member-record.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { BUCKETS } from './layout.mjs';
import { writtenOnRevision } from './key-revisions.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * The NATS board's members' records (`member-records.mjs`): each member's record is its key in the
 * `presence` bucket, which every member's credential may read and only the member's may write. A
 * write is the record read, changed and written against the revision it was read at, made again on
 * the record as it then is where the bucket refuses it for another write that came first.
 *
 * A key that holds no record that parses, such as the `{ until }` a heartbeat of an earlier board
 * wrote, is read as none, and a write replaces it.
 *
 * @param {(work: (client: object, ...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<unknown>} as
 *   runs an operation on the port's client, as the adapter runs each of its operations
 * @returns {import('../member-records.mjs').MemberRecordStore} whose `change` refuses `not-granted`
 *   for a member other than the one whose credential reached the board, before anything is written
 */
export function natsMemberRecords(as) {
  return {
    read: as(async (client, member) => (await recordAt(client, requireMemberId(member))).record),
    change: as((client, member, change) => changed(client, member, change)),
  };
}

async function changed(client, member, change) {
  requireOwn(client, member);
  const key = SUBJECTS.memberKey(member);
  for (;;) {
    const { record, revision } = await recordAt(client, member);
    const next = await change(record);
    if (next === undefined) return undefined;
    const text = serialiseMemberRecord(next);
    if (await writtenOnRevision(client, { bucket: BUCKETS.presence, key, revision, text }, () => textAt(client, member))) return next;
  }
}

/** @returns {Promise<{ record: import('../member-record.mjs').MemberRecord | undefined, revision: number }>} */
async function recordAt(client, member) {
  const { text, revision } = await textAt(client, member);
  return { record: memberRecordOrNone(text), revision };
}

/** @returns {Promise<{ text: string | undefined, revision: number }>} what the member's key holds, and its last entry's revision, 0 where it has none */
async function textAt(client, member) {
  const entry = await (await client.bucket(BUCKETS.presence)).get(SUBJECTS.memberKey(member));
  if (entry === null) return { text: undefined, revision: 0 };
  return { text: entry.operation === 'PUT' ? entry.string() : undefined, revision: entry.revision };
}


/** @throws {BoardRefusal} `not-granted` where `member` is not the member whose credential the board was reached with */
function requireOwn(client, member) {
  if (!requireMemberId(member).equals(client.member)) {
    throw new BoardRefusal('not-granted', `this credential is ${client.member}'s, so it does not write the record of ${member}`);
  }
}
