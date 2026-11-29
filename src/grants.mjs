import { MemberId, requireMemberId } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { shaped } from './shape.mjs';

const TABLE = { members: 'object' };
/** The grant lists a member entry may carry, and the permission each one becomes. */
const GRANT_LISTS = { address: 'mayAddress', read: 'mayRead' };
const ENTRY = { ...Object.fromEntries(Object.keys(GRANT_LISTS).map((list) => [list, 'list?'])), user: 'text?' };

/**
 * @typedef {{ mayAddress: Set<string>, mayRead: Set<string>, user?: string }} Permissions member
 *   ids as text, and the operating-system user the member runs as where its entry names one
 * @typedef {Map<string, Permissions>} Grants keyed by each defined member id's text
 */

/**
 * Turns a table of who works with whom into each member's permissions, closed by default: a member
 * may address and read only whom its entry lists.
 *
 * The table is `{ "members": { "<member id>": { "address": ["<id>", …], "read": ["<id>", …], "user": "<name>" } } }`;
 * an entry may leave out either list, and `user`, the operating-system user the member runs as.
 *
 * @param {unknown} table
 * @returns {Grants}
 * @throws {BoardRefusal} `bad-grants` for a table of any other shape, an id that is not a member id,
 *   a `user` that is not non-empty text, or a grant naming a member the table does not define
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

/**
 * The rule for who may make a request of the board at all: a member the grants define.
 *
 * @param {Grants} grants
 * @param {MemberId} member
 * @throws {BoardRefusal} `not-granted` for a member the grants do not define; `bad-member` for an
 *   argument that is not a `MemberId`
 */
export function refuseUnlessDefined(grants, member) {
  if (permissionsOfMember(grants, member) === undefined) throw new BoardRefusal('not-granted', `${member} is not a member the grants define`);
}

/**
 * @param {Grants} grants
 * @param {MemberId} member
 * @returns {string | undefined} the operating-system user the member's entry names, if any
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function userOf(grants, member) {
  return permissionsOfMember(grants, member)?.user;
}

function permissionsOfMember(grants, member) {
  return grants.get(requireMemberId(member).toString());
}

function permissionsFromEntry(id, entry, defined) {
  const lists = shaped(entry, ENTRY, { code: 'bad-grants', what: `the grants of ${id}` });
  const permissions = Object.entries(GRANT_LISTS).map(([list, permission]) => [permission, grantedSet(id, list, lists[list] ?? [], defined)]);
  return Object.fromEntries(lists.user === undefined ? permissions : [...permissions, ['user', lists.user]]);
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

/**
 * The grants of several tables taken together: a member defined in more than one table has every
 * permission each of them gives it, and a table may grant a member another table defines.
 *
 * @param {unknown[]} tables each of the shape `grantsFrom` takes
 * @returns {Grants} with no tables, grants that let no one do anything
 * @throws {BoardRefusal} `bad-grants` for a table `grantsFrom` would refuse, judged against the union,
 *   or tables naming one member two different users
 */
export function grantsFromTables(tables) {
  const merged = new Map();
  for (const table of tables) {
    const { members } = shaped(table, TABLE, { code: 'bad-grants', what: 'a grants table' });
    for (const [id, entry] of Object.entries(members)) merged.set(id, unitedEntry(id, merged.get(id), shaped(entry, ENTRY, { code: 'bad-grants', what: `the grants of ${id}` })));
  }
  return grantsFrom({ members: Object.fromEntries(merged) });
}

function unitedEntry(id, earlier = {}, later) {
  const lists = Object.keys(GRANT_LISTS).map((list) => [list, [...new Set([...(earlier[list] ?? []), ...(later[list] ?? [])])]]);
  return Object.fromEntries([...lists, ['user', unitedUser(id, earlier.user, later.user)]]);
}

function unitedUser(id, earlier, later) {
  if (earlier !== undefined && later !== undefined && earlier !== later) {
    throw new BoardRefusal('bad-grants', `the grants tables name ${id} the user ${JSON.stringify(earlier)} and the user ${JSON.stringify(later)}`);
  }
  return earlier ?? later;
}

/**
 * The rule for who may be shown one message whole: its recipient, and whoever may read its sender's traffic.
 *
 * @param {Grants} grants
 * @param {MemberId} reader
 * @param {{ from: MemberId, to: MemberId }} message
 * @returns {boolean}
 */
export function mayShow(grants, reader, message) {
  if (permissionsOfMember(grants, reader) === undefined) return false;
  return requireMemberId(message.to).equals(reader) || mayRead(grants, reader, message.from);
}
