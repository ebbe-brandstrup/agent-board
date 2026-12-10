import { userOf } from '../grants.mjs';
import { BoardRefusal } from '../refusal.mjs';

/**
 * The rule for trusting a member's own folder, its outbox and its state alike: where the member's
 * grants entry names an operating-system user, the folder is the member's only when that user owns
 * it; where the entry names no user, any owner's folder is taken on the grants alone.
 *
 * @param {object} input
 * @param {import('../grants.mjs').Grants} input.grants the union of the grants tables
 * @param {Map<string, number>} input.userIds the user id of each user the grants name, where found
 * @param {MemberId} input.member
 * @param {number} input.uid the user id that owns the folder
 * @param {string} input.what how a refusal names the folder
 * @returns {BoardRefusal | undefined} undefined where the folder is the member's; otherwise
 *   `bad-grants` for a named user the machine does not have, and `not-granted` for a folder another
 *   user owns
 */
export function membersFolderRefusal({ grants, userIds, member, uid, what }) {
  const user = userOf(grants, member);
  if (user === undefined) return undefined;
  if (!userIds.has(user)) return new BoardRefusal('bad-grants', `the grants name the user ${JSON.stringify(user)} for ${member}, and no such user was found`);
  if (userIds.get(user) !== uid) return new BoardRefusal('not-granted', `${what} of ${member} is owned by the user with id ${uid}, not by ${JSON.stringify(user)}, whom the grants name for it`);
  return undefined;
}

/**
 * Where a request in a member's outbox comes from, as the board's one rule takes it: refused where
 * the outbox is not the member's; otherwise verified by the operating-system user the member's entry
 * names, which owns the outbox, where no other member's entry names that user; and otherwise taken
 * on the grants alone, since any process of the board's user, or of a user several members share,
 * may write the outbox.
 *
 * @param {{ grants: import('../grants.mjs').Grants, userIds: Map<string, number>, member: MemberId, uid: number }} input
 *   as `membersFolderRefusal` takes it
 * @returns {{ refusal: BoardRefusal } | { verifiedBy: 'os-user' | 'grants-alone' }}
 */
export function outboxOrigin(input) {
  const refusal = membersFolderRefusal({ ...input, what: 'the outbox' });
  if (refusal !== undefined) return { refusal };
  return { verifiedBy: isUserOfOneMember(input.grants, userOf(input.grants, input.member)) ? 'os-user' : 'grants-alone' };
}

function isUserOfOneMember(grants, user) {
  return user !== undefined && [...grants.members.values()].filter((permissions) => permissions.user === user).length === 1;
}

/**
 * @param {{ grants: import('../grants.mjs').Grants, userIds: Map<string, number>, member: MemberId, uid: number }} input
 *   as `membersFolderRefusal` takes it
 * @returns {boolean} whether the folder is the member's
 */
export function isMembersFolder(input) {
  return membersFolderRefusal({ ...input, what: 'the folder' }) === undefined;
}

/**
 * The rule for making a member's folders, which only the member's own user may do: the one rule of
 * `membersFolderRefusal`, asked of the user making them and again of a folder that is there
 * already, so that a folder another user made is refused rather than written into. Where the
 * member's entry names no user, any user may make them and any owner's is taken.
 *
 * @param {object} input
 * @param {import('../grants.mjs').Grants} input.grants
 * @param {Map<string, number>} input.userIds as `membersFolderRefusal` takes it
 * @param {MemberId} input.member
 * @param {number} input.maker the user id of the process making the folders
 * @param {{ uid: number, what: string } | undefined} input.existing the owner of the member's
 *   outbox or state folder already there, and how a refusal names it
 * @returns {BoardRefusal | undefined} undefined where the maker may make them, and any folder
 *   there is is the member's
 */
export function makingRefusal({ grants, userIds, member, maker, existing }) {
  const refusal = membersFolderRefusal({ grants, userIds, member, uid: maker, what: 'the folder this command would make' });
  if (refusal !== undefined || existing === undefined) return refusal;
  return membersFolderRefusal({ grants, userIds, member, uid: existing.uid, what: existing.what });
}
