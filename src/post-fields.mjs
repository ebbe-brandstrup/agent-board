import { BoardRefusal } from './refusal.mjs';
import { shaped } from './shape.mjs';

/** The most fields one post carries. */
export const MAX_FIELDS = 16;

/** The most characters in a field's key. */
export const MAX_FIELD_KEY_LENGTH = 64;

const KEY = /^[a-z][a-z0-9-]*$/;

/** What a post's project and effort are called, which the board stamps from the grants. */
const STAMPED = ['project', 'effort'];
const REFUSAL = { code: 'bad-field', what: "a post's fields" };
const QUESTION = { source: 'line', id: 'line' };

/**
 * @typedef {Readonly<Record<string, string> & { question?: Readonly<{ source: string, id: string }> }>} PostFields
 */

/**
 * The short fields a sender gives a post, which the board carries and never interprets. Each is a
 * key of lower-case letters, digits and "-", beginning with a letter, and a short line
 * (`isShortLine`), but `question`, a reference to a question some other system owns: its source and
 * its id there, each a short line.
 *
 * @param {unknown} value
 * @returns {PostFields} a frozen copy, its keys in the order given
 * @throws {BoardRefusal} `bad-field` for anything else, for more than `MAX_FIELDS` fields, for a key
 *   longer than `MAX_FIELD_KEY_LENGTH`, and for `project` or `effort`, which the board gives a post itself
 */
export function postFields(value) {
  const keys = value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
  refuseKeys(keys);
  const given = shaped(value, Object.fromEntries(keys.map((key) => [key, key === 'question' ? 'object' : 'line'])), REFUSAL);
  if (given.question !== undefined) given.question = Object.freeze(shaped(given.question, QUESTION, { code: 'bad-field', what: "a post's question" }));
  return Object.freeze(given);
}

function refuseKeys(keys) {
  const stamped = keys.find((key) => STAMPED.includes(key));
  if (stamped !== undefined) throw new BoardRefusal('bad-field', `a post's ${stamped} is given by the board, from the grants, and is not a field its sender gives`);
  const malformed = keys.find((key) => !KEY.test(key) || key.length > MAX_FIELD_KEY_LENGTH);
  if (malformed !== undefined) throw new BoardRefusal('bad-field', `a field's key is lower-case letters, digits and "-", begins with a letter and is at most ${MAX_FIELD_KEY_LENGTH} characters, unlike ${JSON.stringify(malformed)}`);
  if (keys.length > MAX_FIELDS) throw new BoardRefusal('bad-field', `a post has at most ${MAX_FIELDS} fields, not ${keys.length}`);
}
