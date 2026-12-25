import { MemberId, MemberPrefix, requireMemberId } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { shaped } from './shape.mjs';

const TABLE = { members: 'object' };
/** The grant lists a member entry may carry, and the permission each one becomes. */
const GRANT_LISTS = { address: 'mayAddress', read: 'mayRead', record: 'mayRecord' };
/** The grant list that takes a prefix beside member ids. */
const PREFIXED_LIST = 'address';
/** What a member entry says of the member once, so tables that say it differently contradict each other. */
const DESCRIPTION = { user: 'text?', project: 'line?', effort: 'line?', role: 'line?', files: 'object?' };
const ENTRY = { ...Object.fromEntries(Object.keys(GRANT_LISTS).map((list) => [list, 'list?'])), ...DESCRIPTION };
const FILES = { at: 'path', seen: 'path?' };

/**
 * @typedef {Readonly<{ at: string, seen: string }>} FilesFolder the folder files for a member are put
 *   in: where its senders reach it, and where the member sees it
 * @typedef {{ mayAddress: Set<string>, mayRead: Set<string>, mayRecord: Set<string>, isPoster: boolean, user?: string,
 *   project?: string, effort?: string, role?: string, files?: FilesFolder }} Permissions member
 *   ids as text, a prefix taken as each defined member it covers; whether it is granted to address
 *   anyone, a prefix that covers no member yet included; and, where the member's entry gives
 *   them, the operating-system user it runs as, its project, effort and role, and its files folder
 * @typedef {{ table: string, why: string, members: string[] | undefined }} GrantsFault what the board
 *   left out of the grants and why: a table it refused whole, a member two tables describe
 *   differently, or a grant naming a member no table defines. `members` are the ids, as text, it leaves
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
 * A table is `{ "members": { "<member id>": { … } } }`, and an entry may carry, each of them optional:
 * - `address`, the members it may post to, each an id or a prefix (`MemberPrefix`), which grants every
 *   defined member under it;
 * - `read` and `record`, the ids of the members whose traffic it may read, and whose messages to
 *   itself it may record for them;
 * - `user`, the operating-system user it runs as;
 * - `project`, `effort` and `role`, who it is, each a short line the board never interprets;
 * - `files`, `{ "at": "<path>", "seen": "<path>" }`, the folder files for it are put in as its senders
 *   reach it, and as it sees it, the same where `seen` is left out.
 *
 * A fault is confined to what it concerns, and reported in `faults` rather than thrown:
 * - a table that is not JSON of that shape, with valid member ids, grants nothing;
 * - a member two tables give a different user, project, effort, role or files folder is defined by neither;
 * - a grant naming a member no table defines grants nothing, and the rest of its table stands. A prefix that
 *   covers no defined member is no fault, since a member may be defined under it later.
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
  const target = requireMemberId(whose);
  const permissions = permissionsOfMember(grants, reader);
  if (permissions === undefined) return false;
  return target.equals(reader) || permissions.mayRead.has(target.toString());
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
 * One table read whole: its entries, each checked as `grantsFromTables` describes it, or the fault that refuses it, naming the members it names where they can be read.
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
  const checked = shaped(entry, ENTRY, { code: 'bad-grants', what: `the grants of ${id}` });
  for (const list of Object.keys(GRANT_LISTS)) checked[list] = (checked[list] ?? []).map((granted) => parsedGrant(list, granted));
  if (checked.files !== undefined) checked.files = checkedFiles(id, checked.files);
  return checked;
}

function parsedGrant(list, granted) {
  return list === PREFIXED_LIST && MemberPrefix.isWritten(granted) ? parsedText(MemberPrefix, granted) : parsedMemberText(granted);
}

function checkedFiles(id, files) {
  const { at, seen = at } = shaped(files, FILES, { code: 'bad-grants', what: `the files folder of ${id}` });
  return Object.freeze({ at, seen });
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

function parsedMemberText(text) {
  return parsedText(MemberId, text);
}

function parsedText(kind, text) {
  try {
    return kind.parse(text).toString();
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
