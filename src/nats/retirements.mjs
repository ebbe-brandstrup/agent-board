import { retiredMembers } from '../grants.mjs';
import { MemberId } from '../member-id.mjs';
import { holding } from '../shape.mjs';
import { BUCKETS } from './layout.mjs';
import { NOTHING } from './published-keys.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * What the `retired` bucket is to hold (`publishedKeys`).
 *
 * @param {import('../grants.mjs').Grants} grants
 * @returns {Map<string, string>} under the key of each member the grants retire, its last successor's id
 */
export function retirementsGiven(grants) {
  return new Map(retiredMembers(grants).map(({ member, successor }) => [SUBJECTS.memberKey(member), successor.toString()]));
}

/**
 * The successor published for a member, any member's to ask.
 *
 * @param {object} client a member's client
 * @param {MemberId} member
 * @returns {Promise<MemberId | undefined>} undefined for a member not published as retired
 * @throws {import('../refusal.mjs').BoardRefusal} `bad-record` where what is published cannot be read
 */
export async function publishedSuccessorOf(client, member) {
  const entry = await client.get(`KV_${BUCKETS.retired}`, `$KV.${BUCKETS.retired}.${SUBJECTS.memberKey(member)}`);
  if (entry === null) return undefined;
  const text = entry.string();
  return text === NOTHING ? undefined : holding({ code: 'bad-record', what: `the successor published for ${member}` }, () => MemberId.parse(text));
}
