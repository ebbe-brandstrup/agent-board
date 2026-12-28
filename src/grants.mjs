import { DESCRIPTION, GRANT_LISTS, PREFIXED_LIST, readTable } from './grants-table.mjs';
import { MemberId, MemberPrefix, requireMemberId } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { retirementsOf } from './retirement.mjs';

/**
 * @typedef {Readonly<{ at: string, seen: string }>} FilesFolder the folder files for a member are put
 *   in: where its senders reach it, and where the member sees it
 * @typedef {{ mayAddress: Set<string>, mayRead: Set<string>, mayRecord: Set<string>, mayReadInbox: Set<string>,
 *   isPoster: boolean, user?: string, project?: string, effort?: string, role?: string,
 *   files?: FilesFolder }} Permissions member ids as text, a prefix taken as each defined member it
 *   covers; whether it is granted to address anyone, a prefix that covers no member yet included; and,
 *   where the member's entry gives them, the operating-system user it runs as, its project, effort and
 *   role, and its files folder
 * @typedef {{ table: string, why: string, members: string[] | undefined }} GrantsFault what the board
 *   left out of the grants and why: a table it refused whole, a member two tables describe
 *   differently, a grant naming a member no table defines, or a retirement it could not
 *   follow. `members` are the ids, as text, it leaves without the grants it would have given, none for a
 *   grant or a retirement left out; undefined where they cannot be read, as from a table that is not JSON.
 * @typedef {Readonly<{ members: Map<string, Permissions>, retired: Map<string, MemberId>, faults: GrantsFault[] }>}
 *   Grants each defined member's permissions and each retired member's last successor, keyed by the
 *   member id's text, and what was left out of them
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
 * A table is `{ "members": { "<member id>": { … } } }`, and an entry may carry, each of them optional:
 * - `address`, the members it may post to, each an id or a prefix (`MemberPrefix`), which grants every
 *   defined member under it;
 * - `read` and `record`, the ids of the members whose traffic it may read, and whose messages to
 *   itself it may record for them;
 * - `inbox`, the ids of the members whose inbox, what is sent to them, it may read;
 * - `retiredTo`, the id of its successor, which retires it (`retirementsOf`);
 * - `user`, the operating-system user it runs as;
 * - `project`, `effort` and `role`, who it is, each a short line the board never interprets;
 * - `files`, `{ "at": "<path>", "seen": "<path>" }`, the folder files for it are put in as its senders
 *   reach it, and as it sees it, the same where `seen` is left out.
 *
 * A fault is confined to what it concerns, and reported in `faults` rather than thrown:
 * - a table that is not JSON of that shape, with valid member ids, grants nothing;
 * - a member two tables give a different user, project, effort, role or files folder is defined by neither;
 * - a grant naming a member no table defines grants nothing, and the rest of its table stands. A prefix that
 *   covers no defined member is no fault, since a member may be defined under it later;
 * - a retirement that cannot be followed to its last successor retires nobody whose chain meets it, and their
 *   other grants stand.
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
  const { successors, faults: unfollowed } = retirementsOf(statedRetirements(accepted), defined);
  faults.push(...unfollowed);
  const retired = new Map([...successors].map(([id, successor]) => [id, MemberId.parse(successor)]));
  return Object.freeze({ members, retired, faults: Object.freeze(faults.map(Object.freeze)) });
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
 * @returns {boolean} whether `member` is defined and may address any member at all, now or, under a
 *   prefix it is granted, once one is defined
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function mayPostAny(grants, member) {
  return permissionsOfMember(grants, member)?.isPoster ?? false;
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
  return isOwnOrGranted(grants, reader, whose, 'mayRead');
}

/**
 * @param {Grants} grants
 * @param {MemberId} reader
 * @param {MemberId} whose
 * @returns {boolean} whether `reader` is defined and may read what is sent to `whose`: to itself, and
 *   otherwise to whom the table grants it
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function mayReadInbox(grants, reader, whose) {
  return isOwnOrGranted(grants, reader, whose, 'mayReadInbox');
}

/** Whether `reader` is defined, and `whose` is itself or among those its `permission` names. */
function isOwnOrGranted(grants, reader, whose, permission) {
  const target = requireMemberId(whose);
  const permissions = permissionsOfMember(grants, reader);
  if (permissions === undefined) return false;
  return target.equals(reader) || permissions[permission].has(target.toString());
}

/**
 * @param {Grants} grants
 * @param {MemberId} member
 * @returns {MemberId | undefined} the last successor of a retired member, and undefined for any other
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function successorOf(grants, member) {
  return grants.retired.get(requireMemberId(member).toString());
}

/**
 * @param {Grants} grants
 * @returns {{ member: MemberId, successor: MemberId }[]} each retired member with its last successor
 */
export function retiredMembers(grants) {
  return [...grants.retired].map(([id, successor]) => ({ member: MemberId.parse(id), successor }));
}

/**
 * @param {Grants} grants
 * @param {MemberId} recorder
 * @param {MemberId} from
 * @returns {boolean} whether `recorder` is defined and may record messages from `from`
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function mayRecord(grants, recorder, from) {
  const target = requireMemberId(from).toString();
  return permissionsOfMember(grants, recorder)?.mayRecord.has(target) ?? false;
}

/**
 * @param {Grants} grants
 * @param {MemberId} member
 * @returns {MemberId[]} the defined members `member` may address, in the order of their ids as text
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function addressable(grants, member) {
  return [...(permissionsOfMember(grants, member)?.mayAddress ?? [])].sort().map((id) => MemberId.parse(id));
}

/**
 * @param {Grants} grants
 * @param {MemberId} member
 * @returns {{ project?: string, effort?: string, role?: string }} who the member's entry says it is,
 *   nothing for a member the grants do not define
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function memberFields(grants, member) {
  return given(permissionsOfMember(grants, member), ['project', 'effort', 'role']);
}

/**
 * The project and effort a post is stamped with: its sender's, or its recipient's where the sender's
 * entry gives neither, as the owner's does not. The two are never mixed, so a stamp is always what
 * one member's entry says.
 *
 * @param {Grants} grants
 * @param {MemberId} from
 * @param {MemberId} to
 * @returns {{ project?: string, effort?: string }}
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function stampFor(grants, from, to) {
  const [sender, recipient] = [from, to].map((member) => given(permissionsOfMember(grants, member), ['project', 'effort']));
  return Object.keys(sender).length > 0 ? sender : recipient;
}

/**
 * @param {Grants} grants
 * @param {MemberId} member
 * @returns {FilesFolder | undefined} the folder files for the member are put in, if its entry names one
 * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
 */
export function filesOf(grants, member) {
  return permissionsOfMember(grants, member)?.files;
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
 * Whether every grants table could be read as far as saying which members it is of. One that could not, as one
 * read while it was being written, grants nothing, and may be what defines a member or grants it what the others
 * do not. So nothing that would be final is decided for want of a grant while there is one.
 *
 * @param {Grants} grants
 * @returns {boolean}
 */
export function areReadWhole(grants) {
  return grants.faults.every(({ members }) => members !== undefined);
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

function given(permissions, fields) {
  return Object.fromEntries(fields.filter((field) => permissions?.[field] !== undefined).map((field) => [field, permissions[field]]));
}

function permissionsOfMember(grants, member) {
  return grants.members.get(requireMemberId(member).toString());
}

/**
 * The entries of the accepted tables united by member: each list the union of the member's lists, and
 * its description what any of them says. A member two tables describe differently is left out, and
 * reported once for each field they differ in.
 */
function mergedEntries(accepted) {
  const byMember = new Map();
  for (const { name, members } of accepted) {
    for (const [id, entry] of members) byMember.set(id, [...(byMember.get(id) ?? []), { name, entry }]);
  }
  const merged = new Map();
  const conflicts = [];
  for (const [id, entries] of byMember) {
    const contradictions = Object.keys(DESCRIPTION).flatMap((field) => contradictionIn(id, field, entries));
    if (contradictions.length === 0) merged.set(id, unitedEntry(entries.map(({ entry }) => entry)));
    conflicts.push(...contradictions);
  }
  return { merged, conflicts };
}

function unitedEntry(entries) {
  const lists = Object.keys(GRANT_LISTS).map((list) => [list, [...new Set(entries.flatMap((entry) => entry[list]))]]);
  return Object.assign({}, ...entries, Object.fromEntries(lists));
}

/** Each successor an accepted table names, as `retirementsOf` takes them. */
function statedRetirements(accepted) {
  return accepted.flatMap(({ name, members }) => [...members].filter(([, { retiredTo }]) => retiredTo !== undefined).map(([member, { retiredTo }]) => ({ table: name, member, successor: retiredTo })));
}

/** The fault of entries that give `id` more than one value for `field`, or none. */
function contradictionIn(id, field, entries) {
  const giving = entries.filter(({ entry }) => entry[field] !== undefined).map(({ name, entry }) => ({ name, value: JSON.stringify(entry[field]) }));
  if (new Set(giving.map(({ value }) => value)).size <= 1) return [];
  const named = giving.map(({ name, value }) => `${name} the ${field} ${value}`).join(' and ');
  return [{ table: giving.map(({ name }) => name).join(', '), why: `the grants tables contradict each other on the ${field} of ${id}, ${named}, so no table grants ${id} anything`, members: [id] }];
}

function danglingGrants(name, members, defined) {
  return [...members].flatMap(([id, entry]) => Object.keys(GRANT_LISTS).flatMap((list) => entry[list].filter((granted) => !MemberPrefix.isWritten(granted) && !defined.has(granted)).map((granted) => ({
    table: name,
    why: `the ${list} grants of ${id} in ${name} name ${granted}, which no grants table defines, so that grant grants nothing`,
    members: [],
  }))));
}

function permissionsFromEntry(entry, defined) {
  const permissions = Object.fromEntries(Object.entries(GRANT_LISTS).map(([list, permission]) => [permission, new Set(entry[list].flatMap((granted) => definedBy(granted, defined)))]));
  const isPoster = permissions.mayAddress.size > 0 || entry[PREFIXED_LIST].some((granted) => MemberPrefix.isWritten(granted));
  return { ...permissions, isPoster, ...given(entry, Object.keys(DESCRIPTION)) };
}

/** The defined members one grant names: itself, or, for a prefix, each one it covers. */
function definedBy(granted, defined) {
  if (!MemberPrefix.isWritten(granted)) return defined.has(granted) ? [granted] : [];
  const prefix = MemberPrefix.parse(granted);
  return [...defined].filter((id) => prefix.covers(MemberId.parse(id)));
}

/**
 * The rule for who may be shown one message whole: its recipient and its sender, whoever may read its
 * recipient's inbox, and whoever may read its sender's traffic.
 *
 * @param {Grants} grants
 * @param {MemberId} reader
 * @param {{ from?: MemberId, to?: MemberId }} message a sender or recipient the board cannot say is nobody's
 * @returns {boolean}
 */
export function mayShow(grants, reader, message) {
  const { from, to } = message;
  return (to !== undefined && mayReadInbox(grants, reader, to)) || (from !== undefined && mayRead(grants, reader, from));
}
