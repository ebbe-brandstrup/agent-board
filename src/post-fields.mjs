import { BoardRefusal } from './refusal.mjs';
import { shaped } from './shape.mjs';
import { MAX_SHORT_LINE_LENGTH } from './short-line.mjs';

/** The most fields one post carries. */
export const MAX_FIELDS = 16;

/** The most characters in a field's key. */
export const MAX_FIELD_KEY_LENGTH = 64;

const KEY = /^[a-z][a-z0-9-]*$/;

/** What a post's project and effort are called, which the board stamps from the grants. */
const STAMPED = ['project', 'effort'];
const REFUSAL = { code: 'bad-field', what: "a post's fields" };
const REFERENCE = { source: 'line', id: 'line' };
const REFERENCES = { question: 'object', typed: 'list' };

/** The most bytes JSON takes for one character of a line: `\uXXXX`, which it writes a lone surrogate as. */
const MAX_ESCAPED_BYTES = 6;

const MAX_REFERENCE_BYTES = JSON.stringify({ source: '', id: '' }).length + 2 * MAX_SHORT_LINE_LENGTH * MAX_ESCAPED_BYTES + ','.length;

/** The most bytes a post's fields take as JSON: `typed` with the most references it holds, and each other field one more. */
export const MAX_FIELDS_BYTES = '{"typed":[]}'.length + MAX_FIELDS * (MAX_FIELD_KEY_LENGTH + '"":,'.length) + 2 * MAX_FIELDS * MAX_REFERENCE_BYTES;

/**
 * @typedef {Readonly<{ source: string, id: string }>} Reference where some other system keeps a thing,
 *   and its id there
 * @typedef {Readonly<Record<string, string> & { question?: Reference, typed?: readonly Reference[] }>} PostFields
 */

/**
 * The short fields a sender gives a post, which the board carries and never interprets. Each is a
 * key of lower-case letters, digits and "-", beginning with a letter, and a short line
 * (`isShortLine`), but two that hold references, each a source and an id there, both short lines:
 * `question`, one reference to a question some other system owns, and `typed`, from one to
 * `MAX_FIELDS` references to texts a program declared it typed into the session.
 *
 * @param {unknown} value
 * @returns {PostFields} a frozen copy, its keys in the order given
 * @throws {BoardRefusal} `bad-field` for anything else, for more than `MAX_FIELDS` fields, for a key
 *   longer than `MAX_FIELD_KEY_LENGTH`, and for `project` or `effort`, which the board gives a post itself
 */
export function postFields(value) {
  const keys = value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
  refuseKeys(keys);
  const given = shaped(value, Object.fromEntries(keys.map((key) => [key, REFERENCES[key] ?? 'line'])), REFUSAL);
  if (given.question !== undefined) given.question = reference(given.question, "a post's question");
  if (given.typed !== undefined) given.typed = typedReferences(given.typed);
  return Object.freeze(given);
}

function typedReferences(references) {
  if (references.length === 0 || references.length > MAX_FIELDS) throw new BoardRefusal('bad-field', `a post names from 1 to ${MAX_FIELDS} typed texts, not ${references.length}`);
  return Object.freeze(references.map((each) => reference(each, "a post's typed text")));
}

function reference(value, what) {
  return Object.freeze(shaped(value, REFERENCE, { code: 'bad-field', what }));
}

function refuseKeys(keys) {
  const stamped = keys.find((key) => STAMPED.includes(key));
  if (stamped !== undefined) throw new BoardRefusal('bad-field', `a post's ${stamped} is given by the board, from the grants, and is not a field its sender gives`);
  const malformed = keys.find((key) => !KEY.test(key) || key.length > MAX_FIELD_KEY_LENGTH);
  if (malformed !== undefined) throw new BoardRefusal('bad-field', `a field's key is lower-case letters, digits and "-", begins with a letter and is at most ${MAX_FIELD_KEY_LENGTH} characters, unlike ${JSON.stringify(malformed)}`);
  if (keys.length > MAX_FIELDS) throw new BoardRefusal('bad-field', `a post has at most ${MAX_FIELDS} fields, not ${keys.length}`);
}

/**
 * The fields a command is given one at a time, as the one set `postFields` takes.
 *
 * @param {[key: string, value: string][] | undefined} pairs each field given by its key
 * @param {Reference | undefined} question the question given beside them
 * @returns {object | undefined} undefined where neither is given
 * @throws {BoardRefusal} `bad-field` for a key given twice, `question` as a field beside a question included
 */
export function fieldsGiven(pairs = [], question) {
  const given = [...pairs, ...(question === undefined ? [] : [['question', question]])];
  const twice = given.find(([key], index) => given.findIndex(([earlier]) => earlier === key) !== index);
  if (twice !== undefined) throw new BoardRefusal('bad-field', `a post has one value for each field, and ${JSON.stringify(twice[0])} is given twice`);
  return given.length === 0 ? undefined : Object.fromEntries(given);
}
