import { MemberId } from '../member-id.mjs';
import { memberListOf, parseMemberList, serialiseMemberList } from '../member-list.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { BUCKETS } from './layout.mjs';
import { NOTHING } from './published-keys.mjs';
import { textOf } from './stored-messages.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * What the `addressable` bucket is to hold (`publishedKeys`).
 *
 * @param {import('../grants.mjs').Grants} grants
 * @returns {Map<string, string>} under the key of each member the grants define, whom it may address
 */
export function listsGiven(grants) {
  return new Map([...grants.members.keys()].map((id) => MemberId.parse(id)).map((member) => [SUBJECTS.memberKey(member), serialiseMemberList(memberListOf(grants, member))]));
}

/**
 * The list published for the member whose credential reached the board, along with its bucket
 * sequence and timestamp for `--if-changed` revision checks.
 *
 * @param {object} client a member's client
 * @returns {Promise<{ listed: import('../member-list.mjs').ListedMember[], seq: number, at: string }>}
 * @throws {BoardRefusal} `not-granted` where none is published for it; `bad-record` for one that cannot be read
 */
export async function publishedListWithSeq(client) {
  const entry = await client.get(`KV_${BUCKETS.addressable}`, `$KV.${BUCKETS.addressable}.${SUBJECTS.memberKey(client.member)}`);
  const text = entry === null ? NOTHING : textOf(entry);
  if (text === NOTHING) throw new BoardRefusal('not-granted', `the board's forwarder has published no list for ${client.member}: the grants do not define it, or no forwarder has run since they did`);
  if (text === undefined) throw new BoardRefusal('bad-record', `the list published for ${client.member} cannot be read`);
  return { listed: parseMemberList(text), seq: entry.seq, at: entry.time?.toISOString() ?? '' };
}

/**
 * The list published for the member whose credential reached the board.
 *
 * @param {object} client a member's client
 * @returns {Promise<import('../member-list.mjs').ListedMember[]>}
 * @throws {BoardRefusal} `not-granted` where none is published for it; `bad-record` for one that cannot be read
 */
export async function publishedListFor(client) {
  return (await publishedListWithSeq(client)).listed;
}
