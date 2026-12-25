/**
 * Which members the grants tables retire and to whom, and what a sender is told of it.
 *
 * @typedef {import('./member-id.mjs').MemberId} MemberId
 * @typedef {import('./grants.mjs').GrantsFault} GrantsFault
 * @typedef {{ table: string, member: string, successor: string }} Statement a table's naming of a member's
 *   successor, the two ids as text
 */

/**
 * Follows each retired member to its last successor: the first in its chain of whom no table states one.
 *
 * A retirement that cannot be followed to its end retires nobody whose chain meets it, and is one fault for each such
 * member: a successor that is not defined, a chain that comes back to itself, or tables that name different successors
 * for one member. The fault takes no grant from the member, so its `members` are none. What is stated of a member not
 * in `defined` is left out, without a fault.
 *
 * @param {Statement[]} stated
 * @param {Set<string>} defined the members the grants define
 * @returns {{ successors: Map<string, string>, faults: GrantsFault[] }} each retired member with its last successor
 */
export function retirementsOf(stated, defined) {
  const statements = Map.groupBy(stated.filter(({ member }) => defined.has(member)), ({ member }) => member);
  const successors = new Map();
  const faults = [];
  for (const member of statements.keys()) {
    const { last, broken } = endOfChain(member, statements, defined);
    if (broken === undefined) successors.set(member, last);
    else faults.push(unfollowedFault(member, broken, statements));
  }
  return { successors, faults };
}

/**
 * Where to write instead of to a retired member. True whoever reads it, the successor itself included.
 *
 * @param {MemberId | string} retired the member, or words for it where the sentence is of more than one
 * @param {MemberId | string} successor likewise
 * @returns {string}
 */
export function whereToWriteInstead(retired, successor) {
  return `${successor} takes the place of ${retired}: any other member writes to ${successor} instead, which takes a grant to address it`;
}

/** What being retired does to a member's messages, to go on with where to write instead. */
const WHAT_RETIRING_DOES = 'is retired: a message posted to it is refused, and what it had not read is returned to its senders';

/**
 * What it means that a member is retired, and what to do: what an answer about the member says in the
 * place of what its state would mean.
 *
 * @param {MemberId} member
 * @param {MemberId} successor
 * @returns {string}
 */
export function meaningOfRetirement(member, successor) {
  return `${member} ${WHAT_RETIRING_DOES}; ${whereToWriteInstead(member, successor)}.`;
}

/** What being retired means, said once for a list whose retired members each name their successor as `retiredTo`. */
export const MEANING_OF_THE_RETIRED = `A member with a \`retiredTo\` ${WHAT_RETIRING_DOES}; ${whereToWriteInstead('that member', 'the successor in `retiredTo`')}.`;

/**
 * The last member of the chain from `member`, or, in `broken`, at which member it cannot be followed and why.
 * The chain is a set, which visits each member once however it is added to, so a chain that comes back to itself ends.
 */
function endOfChain(member, statements, defined) {
  const chain = new Set([member]);
  for (const current of chain) {
    if (!statements.has(current)) return { last: current };
    const [next, ...others] = new Set(statements.get(current).map(({ successor }) => successor));
    if (others.length > 0) return { broken: { at: current, why: 'the tables do not agree on one' } };
    if (!defined.has(next)) return { broken: { at: current, why: `the grants do not define ${next}` } };
    chain.add(next);
  }
  const at = [...chain].at(-1);
  return { broken: { at, why: `the successors of ${at} lead back to it` } };
}

function unfollowedFault(member, { at, why }, statements) {
  const chain = [...new Set([member, at])].map((each) => inWords(statements.get(each))).join(', and ');
  return {
    table: statements.get(member).map(({ table }) => table).join(', '),
    why: `${chain}, but ${why}, so ${member} is not retired and its other grants stand`,
    members: [],
  };
}

function inWords(statements) {
  return statements.map(({ table, member, successor }) => `${table} names ${successor} as the successor of ${member}`).join(' and ');
}
