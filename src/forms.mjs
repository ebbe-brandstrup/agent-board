import { parseArgs } from 'node:util';
import { BoardId } from './ids.mjs';
import { MemberId } from './member-id.mjs';
import { harnessProcessOf } from './process-identity.mjs';
import { BoardRefusal } from './refusal.mjs';

/** What each placeholder of a form reads its value as. */
const KINDS = {
  id: (text) => MemberId.parse(text),
  ms: wholeMilliseconds,
  msg: boardIdFromInvocation,
  msgs: boardIdsFromInvocation,
  text: (text) => text,
  name: nonEmptyText,
  process: harnessProcessGiven,
};

const UNITS = /\[--(?<optionalName>[a-z-]+)(?: <(?<optionalKind>[a-z]+)>)?\]|--(?<requiredName>[a-z-]+) <(?<requiredKind>[a-z]+)>|<(?<positionalKind>[a-z]+)>/g;

/**
 * @typedef {{ name: string, kind?: string, required: boolean }} OptionSpec an option without a kind is a flag
 * @typedef {{ options: OptionSpec[], positionals: string[] }} Form
 */

/**
 * Reads a subcommand's form as its help writes it, such as `<msg> --as <id> [--timeout <ms>]`:
 * `--name <kind>` is a required option, `[--name <kind>]` an optional one, `[--name]` a flag and
 * `<kind>` a positional named for its kind. The kinds are `id` (a member id), `ms` (a whole number
 * of milliseconds), `msg` (a message's board id), `msgs` (board ids separated by commas, each kept once), `text`, `name` (non-empty text naming
 * something outside the board, such as a harness or its session), and `process` (a harness process's
 * identity, `{ host, pid, startedAt }` as JSON, as a receiver records it).
 *
 * @param {string} text
 * @returns {Form}
 * @throws {Error} for a placeholder that names no kind
 */
export function formOf(text) {
  const units = [...text.matchAll(UNITS)].map(({ groups }) => unitOf(groups));
  for (const kind of units.map((unit) => unit.kind).filter((kind) => kind !== undefined && !Object.hasOwn(KINDS, kind))) {
    throw new Error(`the form ${JSON.stringify(text)} names <${kind}>, which is no kind of value`);
  }
  return Object.freeze({
    options: units.filter((unit) => unit.name !== undefined),
    positionals: units.filter((unit) => unit.name === undefined).map((unit) => unit.kind),
  });
}

/**
 * Reads an invocation's arguments against a form.
 *
 * @param {Form} form
 * @param {string[]} args
 * @returns {Record<string, unknown>} each option under its name in camel case (a flag as a boolean,
 *   an optional option left out as absent) and each positional under its kind's name
 * @throws {BoardRefusal} `bad-invocation` for an unknown option or one without its value, a missing
 *   required option or positional, an extra positional, milliseconds that are not a whole number, a
 *   message id that is not a board id, an empty name, or a process that is not a harness process's identity; `bad-member` for a malformed member id
 */
export function argumentsFor(form, args) {
  const { values, positionals } = parsedArguments(form, args);
  refuseMissingOrExtra(form, values, positionals);
  const options = form.options.filter(({ name }) => values[name] !== undefined).map((option) => [camelCase(option.name), valueOf(option, values[option.name])]);
  const flagsLeftOut = form.options.filter(({ kind, name }) => kind === undefined && values[name] === undefined).map(({ name }) => [camelCase(name), false]);
  const named = form.positionals.map((kind, index) => [kind, KINDS[kind](positionals[index])]);
  return Object.fromEntries([...options, ...flagsLeftOut, ...named]);
}

/**
 * @param {Form} form
 * @returns {boolean} whether an invocation with no arguments lacks something the form requires
 */
export function requiresSomething(form) {
  return form.positionals.length > 0 || form.options.some(({ required }) => required);
}

/**
 * Whether an invocation asks for its command's contract: `--help` anywhere before a `--`, after which
 * an argument is text whatever it looks like. No form takes `--help`, as an option or as another
 * option's value, so this takes no invocation a form would have.
 *
 * @param {string[]} args
 * @returns {boolean}
 */
export function asksForHelp(args) {
  const textFrom = args.indexOf('--');
  return (textFrom === -1 ? args : args.slice(0, textFrom)).includes('--help');
}

function unitOf({ optionalName, optionalKind, requiredName, requiredKind, positionalKind }) {
  if (requiredName !== undefined) return { name: requiredName, kind: requiredKind, required: true };
  if (optionalName !== undefined) return { name: optionalName, kind: optionalKind, required: false };
  return { kind: positionalKind };
}

function parsedArguments(form, args) {
  const options = Object.fromEntries(form.options.map(({ name, kind }) => [name, { type: kind === undefined ? 'boolean' : 'string' }]));
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new BoardRefusal('bad-invocation', error.message);
  }
}

function refuseMissingOrExtra(form, values, positionals) {
  const missing = form.options.filter(({ required, name }) => required && values[name] === undefined).map(({ name }) => `--${name}`);
  if (missing.length > 0) throw new BoardRefusal('bad-invocation', `needs ${missing.join(' and ')}`);
  if (positionals.length < form.positionals.length) {
    throw new BoardRefusal('bad-invocation', `needs ${form.positionals.slice(positionals.length).map((kind) => `<${kind}>`).join(' and ')}`);
  }
  if (positionals.length > form.positionals.length) {
    throw new BoardRefusal('bad-invocation', `does not take ${positionals.slice(form.positionals.length).map((value) => JSON.stringify(value)).join(', ')}`);
  }
}

function valueOf({ kind }, value) {
  return kind === undefined ? value : KINDS[kind](value);
}

function wholeMilliseconds(text) {
  if (!/^\d+$/.test(text)) throw new BoardRefusal('bad-invocation', `milliseconds are a whole number, not ${JSON.stringify(text)}`);
  return Number(text);
}

function nonEmptyText(text) {
  if (text === '') throw new BoardRefusal('bad-invocation', 'a name is non-empty text');
  return text;
}

function boardIdFromInvocation(text) {
  try {
    return BoardId.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-invocation', error.message);
  }
}

function boardIdsFromInvocation(text) {
  const ids = text.split(',').map(boardIdFromInvocation);
  return ids.filter((id, index) => ids.findIndex((earlier) => earlier.equals(id)) === index);
}

function camelCase(name) {
  return name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function harnessProcessGiven(text) {
  try {
    return harnessProcessOf(JSON.parse(text));
  } catch {
    throw new BoardRefusal('bad-invocation', `a harness process is its identity as JSON, { "host", "pid", "startedAt" }, not ${JSON.stringify(text)}`);
  }
}
