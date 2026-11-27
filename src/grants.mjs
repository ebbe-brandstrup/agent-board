import { MemberId, requireMemberId } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { shaped } from './shape.mjs';

const TABLE = { members: 'object' };
/** The grant lists a member entry may carry, and the permission each one becomes. */
const GRANT_LISTS = { address: 'mayAddress', read: 'mayRead' };
const ENTRY = Object.fromEntries(Object.keys(GRANT_LISTS).map((list) => [list, 'list?']));

/**
 * @typedef {{ mayAddress: Set<string>, mayRead: Set<string> }} Permissions member ids as text
 * @typedef {Map<string, Permissions>} Grants keyed by each defined member id's text
 */

/**
 * Turns a table of who works with whom into each member's permissions, closed by default: a member
 * may address and read only whom its entry lists.
 *
 * The table is `{ "members": { "<member id>": { "address": ["<id>", …], "read": ["<id>", …] } } }`;
 * an entry may leave out either list.
 *
 * @param {unknown} table
 * @returns {Grants}
 * @throws {BoardRefusal} `bad-grants` for a table of any other shape, an id that is not a member id,
 *   or a grant naming a member the table does not define
 */
export function grantsFrom(table) {
  const { members } = shaped(table, TABLE, { code: 'bad-grants', what: 'a grants table' });
  const entries = Object.entries(members);
  const defined = new Set(entries.map(([id]) => parsedMemberText(id)));
  return new Map(entries.map(([id, entry]) => [parsedMemberText(id), permissionsFromEntry(id, entry, defined)]));
}

/**
 * @param {Grants} grants
 * @param {MemberId} from
 * @param {MemberId} to
 * @returns {boolean} whether `from` is defined and may address `to`
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function mayPost(grants, from, to) {
  const target = requireMemberId(to).toString();
  return permissionsOfMember(grants, from)?.mayAddress.has(target) ?? false;
}

/**
 * @param {Grants} grants
 * @param {MemberId} reader
 * @param {MemberId} whose
 * @returns {boolean} whether `reader` is defined and may read the traffic of `whose`: its own, and
 *   otherwise whom the table grants it
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function mayRead(grants, reader, whose) {
  const target = requireMemberId(whose);
  const permissions = permissionsOfMember(grants, reader);
  if (permissions === undefined) return false;
  return target.equals(reader) || permissions.mayRead.has(target.toString());
}

function permissionsOfMember(grants, member) {
  return grants.get(requireMemberId(member).toString());
}

function permissionsFromEntry(id, entry, defined) {
  const lists = shaped(entry, ENTRY, { code: 'bad-grants', what: `the grants of ${id}` });
  const permissions = Object.entries(GRANT_LISTS).map(([list, permission]) => [permission, grantedSet(id, list, lists[list] ?? [], defined)]);
  return Object.fromEntries(permissions);
}

function grantedSet(id, list, granted, defined) {
  const members = granted.map(parsedMemberText);
  const undefinedMember = members.find((member) => !defined.has(member));
  if (undefinedMember !== undefined) {
    throw new BoardRefusal('bad-grants', `the ${list} grants of ${id} name ${undefinedMember}, which the table does not define`);
  }
  return new Set(members);
}

function parsedMemberText(text) {
  try {
    return MemberId.parse(text).toString();
  } catch (error) {
    throw new BoardRefusal('bad-grants', `the grants table names an invalid member id: ${error.message}`);
  }
}
