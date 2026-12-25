import { isAbsolutePath, MAX_PATH_LENGTH } from './absolute-path.mjs';
import { BoardRefusal } from './refusal.mjs';
import { isShortLine, MAX_SHORT_LINE_LENGTH } from './short-line.mjs';
import { msOfTime, timeText } from './time-forms.mjs';

/** The field types a shape names, each with what it accepts and how a refusal describes it. */
const TYPES = {
  text: { accepts: (value) => typeof value === 'string' && value !== '', described: 'non-empty text' },
  string: { accepts: (value) => typeof value === 'string', described: 'text' },
  line: { accepts: isShortLine, described: `one line of text of at most ${MAX_SHORT_LINE_LENGTH} characters` },
  path: { accepts: isAbsolutePath, described: `an absolute path of one line and at most ${MAX_PATH_LENGTH} characters` },
  boolean: { accepts: (value) => typeof value === 'boolean', described: 'true or false' },
  list: { accepts: Array.isArray, described: 'a list' },
  object: { accepts: isJsonObject, described: 'a JSON object' },
  time: { accepts: isTime, described: 'a UTC time as Date#toISOString writes it, with a four-digit year' },
  milliseconds: { accepts: isPositiveInteger, described: 'a whole number of milliseconds above 0' },
  'positive-integer': { accepts: isPositiveInteger, described: 'a whole number above 0' },
  count: { accepts: (value) => Number.isSafeInteger(value) && value >= 0, described: 'a whole number from 0' },
};

/** UTC as `Date#toISOString` writes it for a year of four digits, the form that orders as text. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * @typedef {Record<string, string>} Fields each field's type: `text`, `string`, `line`, `path`,
 *   `boolean`, `list`, `object`, `time`, `milliseconds`, `positive-integer` or `count`, with a `?` suffix for an
 *   optional field
 * @typedef {{ code: string, what: string }} Refusal the code to refuse with, and how the refusal's
 *   reason names the value
 */

/**
 * Checks a value parsed from JSON against declared fields. A field whose value is `undefined` is
 * absent.
 *
 * @param {unknown} value
 * @param {Fields} fields
 * @param {Refusal} refusal
 * @returns {Record<string, unknown>} a new object holding the declared fields that are present, in
 *   declared order
 * @throws {BoardRefusal} with `refusal.code` for anything but a JSON object, an undeclared key, a
 *   missing required field or a field of the wrong type
 */
export function shaped(value, fields, refusal) {
  const refuse = refuserFor(refusal);
  if (!isJsonObject(value)) refuse('must be a JSON object');
  const present = Object.keys(value).filter((key) => value[key] !== undefined);
  const undeclared = present.filter((key) => !Object.hasOwn(fields, key));
  if (undeclared.length > 0) refuse(`does not take ${undeclared.join(', ')}`);
  const declared = Object.entries(fields).map(([name, spec]) => ({ name, ...fieldSpec(spec) }));
  const missing = declared.filter(({ name, optional }) => !optional && !present.includes(name));
  if (missing.length > 0) refuse(`needs ${missing.map(({ name }) => name).join(' and ')}`);
  const mistyped = declared.find(({ name, type }) => present.includes(name) && !TYPES[type].accepts(value[name]));
  if (mistyped) refuse(`${mistyped.name} must be ${TYPES[mistyped.type].described}`);
  return Object.fromEntries(declared.filter(({ name }) => present.includes(name)).map(({ name }) => [name, value[name]]));
}

/**
 * Checks a value parsed from JSON whose field `key` names which row of `kinds` its other fields
 * follow.
 *
 * @param {unknown} value
 * @param {{ key: string, kinds: Record<string, Fields>, absent?: string }} selection `absent` is
 *   the kind of a value without `key`; with none given, a value without `key` is refused
 * @param {Refusal} refusal
 * @returns {Record<string, unknown>} `{ [key]: kind }` followed by the fields `shaped` keeps
 * @throws {BoardRefusal} with `refusal.code` for anything but a JSON object, a kind that names no
 *   row of `kinds`, or fields that do not follow the row
 */
export function kinded(value, { key, kinds, absent }, refusal) {
  const refuse = refuserFor(refusal);
  if (!isJsonObject(value)) refuse('must be a JSON object');
  const { [key]: named, ...fields } = value;
  const kind = named === undefined ? absent : named;
  if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind)) {
    refuse(`names the ${key} ${JSON.stringify(kind) ?? 'nothing'}; the ${key}s are ${Object.keys(kinds).join(', ')}`);
  }
  return { [key]: kind, ...shaped(fields, kinds[kind], refusal) };
}

/**
 * Reads JSON text.
 *
 * @param {string} text
 * @param {Refusal} refusal
 * @returns {unknown} the value the text holds
 * @throws {BoardRefusal} with `refusal.code` for text that is not JSON, naming `refusal.what`
 */
export function parsedJson(text, refusal) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal(refusal.code, `${refusal.what} is JSON: ${error.message}`);
  }
}

/**
 * Reads a value that a thing holds, so a refusal of the value is the thing's refusal.
 *
 * @param {Refusal} refusal the thing's code and name
 * @param {() => T} read reads the held value, as an id's `parse`
 * @returns {T} what `read` returns
 * @throws {BoardRefusal} with `refusal.code`, naming `refusal.what` and the reason, where `read`
 *   refuses; any other error `read` throws passes unchanged
 * @template T
 */
export function holding(refusal, read) {
  try {
    return read();
  } catch (error) {
    if (error instanceof BoardRefusal) throw new BoardRefusal(refusal.code, `${refusal.what} holds ${error.message}`);
    throw error;
  }
}

function fieldSpec(spec) {
  const optional = spec.endsWith('?');
  return { type: optional ? spec.slice(0, -1) : spec, optional };
}

function refuserFor({ code, what }) {
  return (why) => {
    throw new BoardRefusal(code, `${what} ${why}`);
  };
}

function isTime(value) {
  return typeof value === 'string' && TIME.test(value) && timeText(msOfTime(value)) === value;
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isJsonObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
