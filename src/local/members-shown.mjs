import { successorOf } from '../grants.mjs';
import { memberListOf } from '../member-list.mjs';
import { readGrants } from './grants-folder.mjs';

/**
 * Whom a reader may address, and what is asked of each member it is shown, both under the grants tables as
 * they stand now.
 *
 * @param {{ grants: string }} folder the board folder as `boardFolder` gives it
 * @param {import('../member-id.mjs').MemberId} reader
 * @param {import('../member-list.mjs').MemberLookUps['memberState']} memberState the port's
 * @returns {Promise<{ listed: import('../member-list.mjs').ListedMember[], lookUps: import('../member-list.mjs').MemberLookUps }>}
 * @throws {import('../refusal.mjs').BoardRefusal} `not-granted` for a reader the grants do not define
 */
export async function membersShownTo(folder, reader, memberState) {
  const grants = await readGrants(folder.grants);
  return { listed: memberListOf(grants, reader), lookUps: { memberState, successorOf: async (member) => successorOf(grants, member) } };
}
