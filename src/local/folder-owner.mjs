import { userOf } from '../grants.mjs';
import { BoardRefusal } from '../refusal.mjs';

/**
 * The rule for trusting a member's own folder, its outbox and its state alike: where the member's
 * grants entry names an operating-system user, the folder is the member's only when that user owns
 * it; where the entry names no user, any owner's folder is taken on the grants alone.
 *
 * @param {object} input
 * @param {Map<string, object> | BoardRefusal} input.grants the union of the grants tables, or the
 *   refusal they were read with
 * @param {Map<string, number>} input.userIds the user id of each user the grants name, where found
 * @param {MemberId} input.member
 * @param {number} input.uid the user id that owns the folder
 * @param {string} input.what how a refusal names the folder
 * @returns {BoardRefusal | undefined} undefined where the folder is the member's; otherwise the
 *   grants' own refusal where they could not be read, `bad-grants` for a named user the machine
 *   does not have, and `not-granted` for a folder another user owns
 */
export function membersFolderRefusal({ grants, userIds, member, uid, what }) {
  if (grants instanceof BoardRefusal) return grants;
  const user = userOf(grants, member);
  if (user === undefined) return undefined;
  if (!userIds.has(user)) return new BoardRefusal('bad-grants', `the grants name the user ${JSON.stringify(user)} for ${member}, and no such user was found`);
  if (userIds.get(user) !== uid) return new BoardRefusal('not-granted', `${what} of ${member} is owned by the user with id ${uid}, not by ${JSON.stringify(user)}, whom the grants name for it`);
  return undefined;
}

/**
 * @param {{ grants: Map<string, object> | BoardRefusal, userIds: Map<string, number>, member: MemberId, uid: number }} input
 *   as `membersFolderRefusal` takes it
 * @returns {boolean} whether the folder is the member's
 */
export function isMembersFolder(input) {
  return membersFolderRefusal({ ...input, what: 'the folder' }) === undefined;
}
