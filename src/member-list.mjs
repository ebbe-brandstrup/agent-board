import { addressable, filesOf, mayRecord, memberFields, refuseUnlessDefined } from './grants.mjs';
import { MemberId } from './member-id.mjs';
import { meaningOfState } from './records.mjs';
import { holding, parsedJson, shaped } from './shape.mjs';

const LIST = { members: 'list' };
const LISTED = { id: 'text', project: 'line?', effort: 'line?', role: 'line?', files: 'object?', recorded: 'boolean?' };
const FILES = { at: 'path', seen: 'path' };
const REFUSAL = { code: 'bad-record', what: "a member's list of whom it may address" };

/**
 * @typedef {Readonly<{ id: MemberId, project?: string, effort?: string, role?: string, files?: import('./grants.mjs').FilesFolder, recorded?: true }>} ListedMember
 *   a member as those that may address it are shown it: its id, what its entry in the grants says of it, and
 *   `recorded` where the one it is listed for may record its messages, as an agent does those its owner types
 */

/**
 * Whom a member may address, each as its entry describes it, in the order of their ids as text.
 *
 * @param {import('./grants.mjs').Grants} grants
 * @param {MemberId} reader itself listed too where it may address itself, as under a prefix that covers it
 * @returns {ListedMember[]}
 * @throws {import('./refusal.mjs').BoardRefusal} `not-granted` for a reader the grants do not define
 */
export function memberListOf(grants, reader) {
  refuseUnlessDefined(grants, reader);
  return addressable(grants, reader).map((id) => {
    const files = filesOf(grants, id);
    return Object.freeze({ id, ...memberFields(grants, id), ...(files === undefined ? {} : { files }), ...(mayRecord(grants, reader, id) ? { recorded: true } : {}) });
  });
}

/** @param {ListedMember[]} list @returns {string} the list as a board stores it, the same text for the same list */
export function serialiseMemberList(list) {
  return JSON.stringify({ members: list });
}

/**
 * @param {string} text
 * @returns {ListedMember[]}
 * @throws {import('./refusal.mjs').BoardRefusal} `bad-record` for text that is no list `serialiseMemberList` wrote
 */
export function parseMemberList(text) {
  return shaped(parsedJson(text, REFUSAL), LIST, REFUSAL).members.map((entry) => {
    const { id, files, ...fields } = shaped(entry, LISTED, REFUSAL);
    return Object.freeze({
      id: holding(REFUSAL, () => MemberId.parse(id)),
      ...fields,
      ...(files === undefined ? {} : { files: Object.freeze(shaped(files, FILES, REFUSAL)) }),
    });
  });
}

/**
 * @param {ListedMember[]} list
 * @param {(member: MemberId) => Promise<{ state: string, since?: string }>} memberState the port's `memberState`
 * @returns {Promise<(ListedMember & { state: string, since?: string })[]>} each member with its state now,
 *   and since when where that is known
 */
export async function withStates(list, memberState) {
  return Promise.all(list.map(async (member) => {
    const { state, since } = await memberState(member.id);
    return { ...member, state, ...(since === undefined ? {} : { since }) };
  }));
}

/**
 * @param {{ state: string }[]} listed
 * @returns {Record<string, string>} what each state among them means for a message posted to a member in it
 */
export function statesSaid(listed) {
  return Object.fromEntries(listed.map(({ state }) => [state, meaningOfState(state)]));
}
