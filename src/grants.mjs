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
 * @typedef {{ table: string, why: string, members: string[] | undefined }} GrantsFault what the board
 *   left out of the grants and why: a table it refused whole, a member two tables give different
 *   users, or a grant naming a member no table defines. `members` are the ids, as text, it leaves
 *   without the grants it would have given, none for a grant left out; undefined where they cannot
 *   be read, as from a table that is not JSON.
 * @typedef {Readonly<{ members: Map<string, Permissions>, faults: GrantsFault[] }>} Grants each defined
 *   member's permissions keyed by its id's text, and what was left out of them
 */

/**
 * The grants of one table, as `grantsFromTables` takes it.
 *
 * @param {unknown} table
 * @param {string} [name] how a fault names the table
 * @returns {Grants}
 */
export function grantsFrom(table, name = 'the grants table') {
  return grantsFromTables([{ name, text: JSON.stringify(table) }]);
}

/**
 * The grants of the tables in a board's grants folder taken together, closed by default: a member
 * may address and read only whom its entries list, and a member defined in more than one table has
 * every permission each of them gives it.
 *
 * A table is `{ "members": { "<member id>": { "address": ["<id>", …], "read": ["<id>", …], "user": "<name>" } } }`;
 * an entry may leave out either list, and `user`, the operating-system user the member runs as.
 *
 * A fault is confined to what it concerns, and reported in `faults` rather than thrown:
 * - a table that is not JSON of that shape, with valid member ids and non-empty users, grants nothing;
 * - a member two tables give different users is defined by neither;
 * - a grant naming a member no table defines grants nothing, and the rest of its table stands.
 *
 * @param {{ name: string, text: string }[]} tables each table's name and its text
 * @returns {Grants}
 */
export function grantsFromTables(tables) {
  const faults = [];
  const accepted = tables.flatMap((table) => {
    const read = readTable(table);
    if (read.fault === undefined) return [read];
    faults.push(read.fault);
    return [];
  });
  const { merged, conflicts } = mergedEntries(accepted);
  faults.push(...conflicts);
  const defined = new Set(merged.keys());
  for (const { name, members } of accepted) faults.push(...danglingGrants(name, members, defined));
  const members = new Map([...merged].map(([id, entry]) => [id, permissionsFromEntry(entry, defined)]));
  return Object.freeze({ members, faults: Object.freeze(faults.map(Object.freeze)) });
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
 * @param {MemberId} member
 * @returns {boolean} whether `member` is defined and may address any member at all
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function mayPostAny(grants, member) {
  return (permissionsOfMember(grants, member)?.mayAddress.size ?? 0) > 0;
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
 * @param {Grants} grants
 * @param {MemberId} member
 * @returns {boolean} whether the grants define the member, so it may make requests of the board and be
 *   handed what is posted to it
 */
export function isDefined(grants, member) {
  return permissionsOfMember(grants, member) !== undefined;
}

/**
 * The rule for who may make a request of the board at all: a member the grants define.
 *
 * @param {Grants} grants
 * @param {MemberId} member
 * @throws {BoardRefusal} `not-granted` for a member the grants do not define, its reason giving each
 *   fault that may be why: those of the tables that name the member, and of any whose members cannot
 *   be read; `bad-member` for an argument that is not a `MemberId`
 */
export function refuseUnlessDefined(grants, member) {
  if (isDefined(grants, member)) return;
  const text = member.toString();
  const causes = grants.faults.filter(({ members }) => members === undefined || members.includes(text)).map(({ why }) => `; ${why}`);
  throw new BoardRefusal('not-granted', `${member} is not a member the grants define${causes.join('')}`);
}

/**
 * The members whose requests a forwarder decides: each member the grants define, and each member a
 * fault left without grants, whose requests `refuseUnlessDefined` then refuses with the fault's reason.
 *
 * @param {Grants} grants
 * @returns {MemberId[]}
 */
export function requesters(grants) {
  const left = grants.faults.flatMap(({ members }) => members ?? []);
  return [...new Set([...grants.members.keys(), ...left])].map((id) => MemberId.parse(id));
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
  return grants.members.get(requireMemberId(member).toString());
}

/**
 * One table read whole: its entries, each id and grant a valid member id and each user non-empty
 * text, or the fault that refuses it, naming the members it names where they can be read.
 */
function readTable({ name, text }) {
  let table;
  try {
    table = JSON.parse(text);
  } catch (error) {
    return { fault: refusedTable(name, `it is not JSON: ${error.message}`, undefined) };
  }
  try {
    const { members } = shaped(table, TABLE, { code: 'bad-grants', what: 'a grants table' });
    const entries = Object.entries(members).map(([id, entry]) => [parsedMemberText(id), checkedEntry(id, entry)]);
    return { name, members: new Map(entries) };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { fault: refusedTable(name, error.message, namedMembers(table)) };
  }
}

function checkedEntry(id, entry) {
  const lists = shaped(entry, ENTRY, { code: 'bad-grants', what: `the grants of ${id}` });
  for (const list of Object.keys(GRANT_LISTS)) lists[list] = (lists[list] ?? []).map(parsedMemberText);
  return lists;
}

function refusedTable(name, why, members) {
  return { table: name, why: `the board refused the grants table ${name}, so it grants nothing: ${why}`, members };
}

/** The member ids a table names, as far as they can be read: undefined where its members are not a JSON object. */
function namedMembers(table) {
  const members = table?.members;
  if (members === null || typeof members !== 'object' || Array.isArray(members)) return undefined;
  return Object.keys(members).flatMap((id) => {
    try {
      return [parsedMemberText(id)];
    } catch {
      return [];
    }
  });
}

/**
 * The entries of the accepted tables united by member: each list the union of the member's lists.
 * A member two tables give different users is left out, and reported.
 */
function mergedEntries(accepted) {
  const merged = new Map();
  const users = new Map();
  const conflicts = [];
  for (const { name, members } of accepted) {
    for (const [id, entry] of members) {
      const earlier = merged.get(id) ?? { address: [], read: [] };
      merged.set(id, { address: [...new Set([...earlier.address, ...entry.address])], read: [...new Set([...earlier.read, ...entry.read])] });
      if (entry.user !== undefined) users.set(id, [...(users.get(id) ?? []), { name, user: entry.user }]);
    }
  }
  for (const [id, given] of users) {
    if (new Set(given.map(({ user }) => user)).size > 1) {
      merged.delete(id);
      conflicts.push(conflictingUsers(id, given));
    } else {
      merged.set(id, { ...merged.get(id), user: given[0].user });
    }
  }
  return { merged, conflicts };
}

function conflictingUsers(id, given) {
  const named = given.map(({ name, user }) => `${name} the user ${JSON.stringify(user)}`).join(' and ');
  return { table: given.map(({ name }) => name).join(', '), why: `the grants tables give ${id} different users, ${named}, so no table grants ${id} anything`, members: [id] };
}

function danglingGrants(name, members, defined) {
  return [...members].flatMap(([id, entry]) => Object.keys(GRANT_LISTS).flatMap((list) => entry[list].filter((granted) => !defined.has(granted)).map((granted) => ({
    table: name,
    why: `the ${list} grants of ${id} in ${name} name ${granted}, which no grants table defines, so that grant grants nothing`,
    members: [],
  }))));
}

function permissionsFromEntry(entry, defined) {
  const permissions = Object.entries(GRANT_LISTS).map(([list, permission]) => [permission, new Set(entry[list].filter((granted) => defined.has(granted)))]);
  return Object.fromEntries(entry.user === undefined ? permissions : [...permissions, ['user', entry.user]]);
}

function parsedMemberText(text) {
  try {
    return MemberId.parse(text).toString();
  } catch (error) {
    throw new BoardRefusal('bad-grants', `the grants table names an invalid member id: ${error.message}`);
  }
}

/**
 * The rule for who may be shown one message whole: its recipient, and whoever may read its sender's traffic.
 *
 * @param {Grants} grants
 * @param {MemberId} reader
 * @param {{ from?: MemberId, to?: MemberId }} message a sender or recipient the board cannot say is nobody's
 * @returns {boolean}
 */
export function mayShow(grants, reader, message) {
  if (permissionsOfMember(grants, reader) === undefined) return false;
  const { from, to } = message;
  return (to !== undefined && requireMemberId(to).equals(reader)) || (from !== undefined && mayRead(grants, reader, from));
}
