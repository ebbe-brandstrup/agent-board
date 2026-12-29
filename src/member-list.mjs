import { addressable, filesOf, mayRecord, memberFields, refuseUnlessDefined } from './grants.mjs';
import { MemberId } from './member-id.mjs';
import { meaningOfState } from './records.mjs';
import { MEANING_OF_THE_RETIRED } from './retirement.mjs';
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
 * @typedef {{ memberState: (member: MemberId) => Promise<{ state: string, since?: string }>,
 *   successorOf: (member: MemberId) => Promise<MemberId | undefined> }} MemberLookUps what is asked of each
 *   listed member, as the port's operations of those names answer it
 */

/**
 * @param {ListedMember[]} list
 * @param {MemberLookUps} lookUps
 * @returns {Promise<(ListedMember & { state: string, since?: string, retiredTo?: MemberId })[]>} each member with
 *   its state now, since when where that is known, and its successor where it is retired
 */
export async function withStates(list, { memberState, successorOf }) {
  return Promise.all(list.map(async (member) => {
    const [{ state, since }, successor] = await Promise.all([memberState(member.id), successorOf(member.id)]);
    return { ...member, state, ...(since === undefined ? {} : { since }), ...(successor === undefined ? {} : { retiredTo: successor }) };
  }));
}

/**
 * @param {{ state: string, retiredTo?: MemberId }[]} listed
 * @returns {Record<string, string>} what each state among the members that are not retired means for a message
 *   posted to a member in it, and under `retired`, where any is, what being retired means
 */
export function statesSaid(listed) {
  const [retired, others] = [listed.filter(isRetired), listed.filter((member) => !isRetired(member))];
  return { ...Object.fromEntries(others.map(({ state }) => [state, meaningOfState(state)])), ...(retired.length === 0 ? {} : { retired: MEANING_OF_THE_RETIRED }) };
}

/**
 * What a listing of members prints.
 *
 * @param {{ state: string, retiredTo?: MemberId }[]} members as `withStates` gives them
 * @returns {{ members: object[], means: Record<string, string> }} the members, with what each state among them means (`statesSaid`)
 */
export function answerOfMembers(members) {
  return { members, means: statesSaid(members) };
}

const isRetired = ({ retiredTo }) => retiredTo !== undefined;
