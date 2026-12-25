import { BoardId } from '../ids.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { parseLabel } from '../thread-listing.mjs';

/**
 * The names of the local board's views of threads, as values.
 *
 * - A member's entry of a thread (`thread-listing.mjs`), one for each commit that changed the thread,
 *   is named by that commit and its label and written once. The member's entry as of a commit is its
 *   newest at or before it.
 * - A post that was ever in a thread has an empty file in the thread's folder, named by its place in
 *   the record and its id and written once.
 */

/** @param {number} commit @param {string} label as `threadLabel` gives it @returns {string} */
export const entryName = (commit, label) => `${commit}.${label}`;

/**
 * @param {string[]} names the names a member's threads folder holds; those that name no entry are none
 * @param {number} commit
 * @returns {{ name: string, label: import('../thread-listing.mjs').ThreadLabel }[]} the entry of each thread as of the commit
 */
export function entriesAt(names, commit) {
  const newest = new Map();
  for (const entry of entriesAmong(names)) {
    if (entry.commit <= commit && !(newest.get(entry.label.id)?.commit > entry.commit)) newest.set(entry.label.id, entry);
  }
  return [...newest.values()].map(({ name, label }) => ({ name, label }));
}

/** @returns {string[]} the entries no reader as of `commit` or later reads: those older than the one of the same thread as of it */
export function entriesReplaced(names, commit) {
  const kept = new Set(entriesAt(names, commit).map(({ name }) => name));
  return entriesAmong(names).filter((entry) => entry.commit <= commit && !kept.has(entry.name)).map(({ name }) => name);
}

/** @returns {boolean} whether some thread has entries, and none as of `commit` */
export function hasEntryOnlyPast(names, commit) {
  const counted = new Set(entriesAt(names, commit).map(({ label }) => label.id));
  return entriesAmong(names).some(({ label }) => !counted.has(label.id));
}

/** @param {{ place: number, id: BoardId }} post @returns {string} the name of its file in its thread's folder, a place no post can have taken for the first */
export const placedName = ({ place, id }) => `${place > 0 ? place : 0}.${id}`;

/** @param {string[]} names the names a thread's folder holds @returns {BoardId[]} the posts they name, in the board's order */
export function placedPosts(names) {
  return names.map((name) => /^(\d+)\.([^.]+)$/.exec(name)).filter((parts) => parts !== null)
    .map(([, place, id]) => ({ place: Number(place), id: boardIdOrUndefined(id) })).filter(({ id }) => id !== undefined)
    .sort((one, other) => one.place - other.place).map(({ id }) => id);
}

function entriesAmong(names) {
  return names.flatMap((name) => {
    const [, commit, label] = /^(\d+)\.(.*)$/.exec(name) ?? [];
    const read = label === undefined ? undefined : parseLabel(label);
    return read === undefined ? [] : [{ name, commit: Number(commit), label: read }];
  });
}

function boardIdOrUndefined(text) {
  try {
    return BoardId.parse(text);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}
