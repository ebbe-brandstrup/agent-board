import { MemberId, MemberPrefix } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { shaped } from './shape.mjs';

const TABLE = { members: 'object' };
/** The grant lists a member entry may carry, and the permission each one becomes. */
export const GRANT_LISTS = { address: 'mayAddress', read: 'mayRead', record: 'mayRecord', inbox: 'mayReadInbox' };
/** The grant list that takes a prefix beside member ids. */
export const PREFIXED_LIST = 'address';
/** What a member entry says of the member once, so tables that say it differently contradict each other. */
export const DESCRIPTION = { user: 'text?', project: 'line?', effort: 'line?', role: 'line?', files: 'object?' };
const ENTRY = { ...Object.fromEntries(Object.keys(GRANT_LISTS).map((list) => [list, 'list?'])), ...DESCRIPTION, retiredTo: 'text?' };
const FILES = { at: 'path', seen: 'path?' };

/**
 * One table read whole, its entries as the `Grants` of its board are made from.
 *
 * @param {{ name: string, text: string }} table
 * @returns {{ name: string, members: Map<string, object> } | { fault: import('./grants.mjs').GrantsFault }} each
 *   entry by its member id's text, every grant list present and every id in its written form; or, for a
 *   table that is not JSON of the shape `grantsFromTables` describes, the fault that refuses it whole,
 *   naming the members it names where they can be read
 */
export function readTable({ name, text }) {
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
  if (checked.retiredTo !== undefined) checked.retiredTo = parsedMemberText(checked.retiredTo);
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
