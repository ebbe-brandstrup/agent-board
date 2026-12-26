import path from 'node:path';
import { launchdPacingProblems, systemdPacingProblems, systemdStartLimitProblems } from './supervisor-pacing.mjs';

/**
 * The checks on this package's documents that a change to the documents alone can break: the
 * command forms they give against the forms the commands' help gives, the commands they show a
 * reader running, their JSON examples and their relative links. Pure: each takes text and answers
 * findings, one sentence each, empty where the documents hold.
 */

/**
 * @param {Array<{ usage: string, subcommands?: Record<string, { arguments: string }> }>} helps each command's `--help` value
 * @returns {string[]} every form the commands give: each usage, and each subcommand with its arguments
 */
export function helpCommandForms(helps) {
  return helps.flatMap(({ usage, subcommands = {} }) => [
    usage,
    ...Object.entries(subcommands).map(([name, { arguments: args }]) => [commandOf(usage), name, args].filter((part) => part !== '').join(' ')),
  ]);
}

/**
 * @param {string} markdown
 * @param {readonly string[]} commands the package's command names
 * @returns {string[]} the command forms the document gives: lines of its code blocks, and backticked
 *   table cells, that start with a command's name
 */
export function documentedCommandForms(markdown, commands) {
  return [...codeBlocks(markdown).flatMap(({ lines }) => lines), ...tableCodeCells(markdown)].filter((text) => commands.includes(text.split(' ')[0]));
}

/**
 * @param {string[]} documented the forms the documents give
 * @param {string[]} given the forms the commands' help gives
 * @returns {string[]} a finding for each form only one side gives
 */
export function commandFormFindings(documented, given) {
  const [documentedSet, givenSet] = [new Set(documented), new Set(given)];
  return [
    ...[...documentedSet].filter((form) => !givenSet.has(form)).map((form) => `documented, but no command gives it: ${form}`),
    ...[...givenSet].filter((form) => !documentedSet.has(form)).map((form) => `given by a command, but not documented: ${form}`),
  ];
}

/**
 * Checks each command the document shows a reader running, in its code blocks and the JSON strings
 * in them, as `node <path>/<command>.mjs <arguments>`: the subcommand, for a command that has them,
 * and every flag must be ones the command gives. Values are not checked. A supervisor's command
 * is checked the same way, as a systemd `ExecStart` line or a launchd `ProgramArguments` array
 * joined into one line, and one that runs no command of the package is a finding. A supervisor's
 * command is read only in the one shape the check knows; any other shape is a finding that it
 * cannot be read, so a command the check cannot see whole never passes unchecked.
 *
 * @param {string} markdown
 * @param {Record<string, { usage: string, subcommands?: Record<string, { arguments: string }> }>} helps each command's `--help` value, by its name
 * @returns {string[]} a finding for each supervisor's command that cannot be read or runs no command
 *   of the package, and for each subcommand or flag a command run does not give
 */
export function invocationFindings(markdown, helps) {
  const blocks = codeBlocks(markdown).map(({ lines }) => lines);
  const launchdJobs = blocks.flatMap(launchdCommandsIn);
  const supervised = [...blocks.flatMap(execStartCommandsIn), ...launchdJobs];
  const commandLines = [...blocks.flat(), ...commandsReadWhole(launchdJobs)];
  return [
    ...supervised.flatMap(({ unreadable }) => unreadable ?? []),
    ...runningNoCommandOfThePackage(commandsReadWhole(supervised), Object.keys(helps)),
    ...subcommandAndFlagFindings(commandLines, helps),
  ];
}

/**
 * A supervisor's command, read whole as one line, or the finding that it cannot be.
 *
 * @typedef {{ command: string, unreadable?: undefined } | { unreadable: string, command?: undefined }} SupervisorCommand
 */

/** @param {SupervisorCommand[]} supervised */
function commandsReadWhole(supervised) {
  return supervised.flatMap(({ command }) => command ?? []);
}

function runningNoCommandOfThePackage(commandLines, commands) {
  return commandLines.filter((line) => invocationsIn(line, commands).length === 0).map((line) => `runs no command of this package: ${line}`);
}

function subcommandAndFlagFindings(commandLines, helps) {
  const invocations = commandLines.flatMap((line) => invocationsIn(line, Object.keys(helps)));
  return invocations.flatMap((invocation) => invocationFinding(invocation, helps[invocation.command]) ?? []);
}

/**
 * Each systemd `ExecStart` line in the lines of one code block, as written, with or without the
 * spaces systemd takes around its `=`. systemd joins a line ending in a backslash to the next; this
 * check does not, so such a line is a finding that its command cannot be read.
 *
 * @returns {SupervisorCommand[]}
 */
function execStartCommandsIn(lines) {
  return lines.filter((line) => /^ExecStart\s*=/.test(line)).map((line) => (line.endsWith('\\')
    ? { unreadable: `cannot read the command an ExecStart runs, which continues onto the next line: ${line}` }
    : { command: line }));
}

/**
 * Each launchd job's command in the lines of one code block, read from every line naming a
 * `ProgramArguments` or `Program` key. Only a `<key>ProgramArguments</key>` line followed by an
 * `<array>` line, lines of one `<string>…</string>` each, and an `</array>` line is read; a
 * `Program` key, whose program launchd runs in place of the array's first word, is not.
 *
 * @returns {SupervisorCommand[]}
 */
function launchdCommandsIn(lines) {
  return lines.flatMap((line, index) => (/<key>(Program|ProgramArguments)<\/key>/.test(line) ? [launchdCommandAt(lines, index)] : []));
}

function launchdCommandAt(lines, keyIndex) {
  const key = lines[keyIndex];
  if (key === '<key>Program</key>') return unreadableJob('it has a Program key, which this check does not read; give the whole command in ProgramArguments');
  if (key !== '<key>ProgramArguments</key>') return unreadableJob(`its key shares a line with other text: ${key}`);
  if (lines[keyIndex + 1] !== '<array>') return unreadableJob('<key>ProgramArguments</key> is not followed on the next line by <array>');
  return launchdArray(lines.slice(keyIndex + 2));
}

const ARRAY_STRING = /^<string>([^<]*)<\/string>$/;

/** The array whose entries begin at the first of `linesAfterOpening`, as its words joined into one command line. */
function launchdArray(linesAfterOpening) {
  const closing = linesAfterOpening.indexOf('</array>');
  if (closing === -1) return unreadableJob('its array has no </array>');
  const entries = linesAfterOpening.slice(0, closing);
  const notOneString = entries.find((line) => !ARRAY_STRING.test(line));
  if (notOneString !== undefined) return unreadableJob(`a line of its array is not one <string>…</string>: ${notOneString}`);
  return { command: entries.map((line) => line.match(ARRAY_STRING)[1]).join(' ') };
}

function unreadableJob(why) {
  return { unreadable: `cannot read the command of a launchd job: ${why}` };
}

/**
 * A supervisor that keeps a forwarder running, one whose command runs `board forward` without
 * `--idle`, must start it again whenever it ends, never give up, and wait at least one forwarder
 * lease between starts: a forwarder started while the last one's lease is live is refused
 * `forwarder-running` and ends, and a supervisor that gives up after such starts leaves the board
 * with no forwarder. Each systemd unit is one code block holding an `ExecStart`, which must give
 * `Restart=always` or `Restart=on-failure`, a `RestartSec=` of at least the lease, and
 * `StartLimitIntervalSec=0` in its `[Unit]` section; each launchd job is one code block holding a
 * `ProgramArguments`, which must give `KeepAlive` as `<true/>` and no `ThrottleInterval` under the
 * lease. A value in a shape the check does not read is a finding, so a pacing it cannot see never
 * passes unchecked. A forwarder run with `--idle` ends by itself, so its supervisor need not start
 * it again; but systemd limits every start of a unit, a path unit's as well, so a systemd unit that
 * runs one must still give `StartLimitIntervalSec=0` in its `[Unit]` section, or a burst of starts
 * refused `forwarder-running` leaves it, and what starts it, given up.
 *
 * @param {string} markdown
 * @param {{ forwarderLease: number }} pacing the board's default forwarder lease, in milliseconds
 * @returns {string[]} a finding for each such supervisor that does not say all of it
 */
export function supervisedForwarderFindings(markdown, { forwarderLease }) {
  return codeBlocks(markdown).flatMap(({ lines }) => [
    ...execStartCommandsIn(lines).filter(keepsAForwarderRunning).flatMap(({ command }) => systemdPacingProblems(lines, forwarderLease).map((problem) => `a systemd unit that keeps a forwarder running ${problem}: ${command}`)),
    ...execStartCommandsIn(lines).filter(startsAForwarderThatEndsIdle).flatMap(({ command }) => systemdStartLimitProblems(lines).map((problem) => `a systemd unit that starts a forwarder ${problem}: ${command}`)),
    ...launchdCommandsIn(lines).filter(keepsAForwarderRunning).flatMap(({ command }) => launchdPacingProblems(lines, forwarderLease).map((problem) => `a launchd job that keeps a forwarder running ${problem}: ${command}`)),
  ]);
}

/** @param {SupervisorCommand} supervised */
function keepsAForwarderRunning({ command }) {
  return forwardsIn(command).some((args) => !args.includes('--idle'));
}

/** @param {SupervisorCommand} supervised */
function startsAForwarderThatEndsIdle({ command }) {
  return forwardsIn(command).some((args) => args.includes('--idle'));
}

/** The arguments of each `board forward` a supervisor's command runs. */
function forwardsIn(command) {
  return command === undefined ? [] : invocationsIn(command, ['board']).map(({ args }) => args).filter(([subcommand]) => subcommand === 'forward');
}

/**
 * @param {string} markdown
 * @param {(table: unknown) => string[]} leftOut the board's own reading of a grants table: why it
 *   leaves out each part of the table it does not take
 * @returns {string[]} a finding for each `json` code block that does not parse, and for each part of
 *   a grants table, a block with `members`, the board leaves out
 */
export function jsonBlockFindings(markdown, leftOut) {
  return codeBlocks(markdown).filter(({ language }) => language === 'json').flatMap(({ lines }) => {
    let value;
    try {
      value = JSON.parse(lines.join('\n'));
    } catch (error) {
      return [`a JSON block does not parse: ${error.message}`];
    }
    if (value === null || typeof value !== 'object' || !('members' in value)) return [];
    return leftOut(value).map((why) => `a grants table the board does not take whole: ${why}`);
  });
}

/**
 * A claude receiver renews itself before Claude Code ends its hook only where the hook's `timeout` is
 * the longest Claude Code holds and the receiver is given no `--timeout` of its own, and wakes its
 * session only where the hook runs with `asyncRewake`, so every hook a document gives that runs
 * `board-receive` for the `claude` harness must say all three. A hook's command is read as the
 * receiver reads its arguments, so every spelling it takes is checked.
 *
 * @param {string} markdown
 * @param {{ limit: number, receiverArguments: (args: string[]) => { harness: string, timeout?: number } }} receiver the
 *   longest hook `timeout`, in seconds, Claude Code holds; and the receiver's own reading of its
 *   arguments, which throws on arguments it refuses
 * @returns {string[]} a finding for each such hook in a `json` code block that says otherwise, and
 *   for each `board-receive` hook whose arguments the receiver refuses
 */
export function claudeHookFindings(markdown, { limit, receiverArguments }) {
  const hooks = codeBlocks(markdown).filter(({ language }) => language === 'json').flatMap(({ lines }) => {
    try {
      return commandHooksIn(JSON.parse(lines.join('\n')));
    } catch {
      return [];
    }
  });
  return hooks.flatMap((hook) => {
    const args = receiverArgsIn(hook.command);
    if (args === undefined) return [];
    let given;
    try {
      given = receiverArguments(args);
    } catch (error) {
      return [`a board-receive hook whose arguments the receiver refuses: ${error.message}`];
    }
    return given.harness === 'claude' ? claudeHookProblems(hook, given, limit) : [];
  });
}

function claudeHookProblems(hook, given, limit) {
  return [
    ...(hook.asyncRewake === true ? [] : ['a claude receiver hook without asyncRewake, whose exit wakes nothing']),
    ...(hook.timeout === limit ? [] : [timeoutProblem(hook.timeout, limit)]),
    ...(given.timeout === undefined ? [] : ['a claude receiver hook given --timeout, which ends the receiver quietly before it renews itself, leaving an idle session deaf; give none']),
  ];
}

function timeoutProblem(timeout, limit) {
  if (timeout === undefined) return `a claude receiver hook with no timeout, so Claude Code's default ends the receiver before it renews itself; give ${limit}`;
  if (timeout > limit) return `a claude receiver hook with a timeout of ${timeout}, more than Claude Code holds, which ends the receiver at once; give ${limit}`;
  return `a claude receiver hook with a timeout of ${timeout}, which ends the receiver before it renews itself; give ${limit}`;
}

/**
 * The arguments a hook's command gives `board-receive`, where the command runs it, as the program
 * itself or as the script `node` runs; undefined otherwise.
 */
function receiverArgsIn(command) {
  const words = shellWords(command);
  const program = path.posix.basename(words[0] ?? '') === 'node' ? words.findIndex((word, index) => index > 0 && !word.startsWith('-')) : 0;
  return program !== -1 && /^board-receive(\.mjs)?$/.test(path.posix.basename(words[program] ?? '')) ? words.slice(program + 1) : undefined;
}

/** A command line's words, as a POSIX shell splits them, with single and double quotes and backslashes taken out. */
function shellWords(command) {
  const words = [];
  let word;
  let quote;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
    } else if (char === '\\' && index + 1 < command.length) {
      index += 1;
      word = (word ?? '') + command[index];
    } else if (quote === '"') {
      if (char === '"') quote = undefined;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** Every object holding a `command` text anywhere inside a parsed JSON value. */
function commandHooksIn(value) {
  if (value === null || typeof value !== 'object') return [];
  const nested = Object.values(value).flatMap(commandHooksIn);
  return typeof value.command === 'string' ? [value, ...nested] : nested;
}

/**
 * Checks that `markdown` includes the exact canonical agy launch recipe in a fenced code block.
 *
 * @param {string} markdown
 * @param {string} expectedRecipe
 * @returns {string[]} a finding when the canonical recipe is absent
 */
export function agyRecipeFindings(markdown, expectedRecipe) {
  const present = codeBlocks(markdown).some(({ lines }) => lines.includes(expectedRecipe));
  return present ? [] : [`does not include the canonical agy launch recipe in a code block: ${expectedRecipe}`];
}

const MIN_FRAME_LINE_LENGTH = 25;

/**
 * Checks that `readmeMarkdown` does not duplicate distinctive prose lines of `frameText` (the
 * shared frame wording owned by `board brief`). Lines inside fenced code blocks of `frameText`
 * (such as the wire-format diagram) and short lines are excluded.
 *
 * @param {string} readmeMarkdown
 * @param {string} frameText
 * @returns {string[]} a finding for each distinctive frame wording line found verbatim in `readmeMarkdown`
 */
export function frameWordingFindings(readmeMarkdown, frameText) {
  const distinctiveLines = proseLinesOutsideCodeBlocks(frameText)
    .map((line) => line.trim())
    .filter((line) => line.length >= MIN_FRAME_LINE_LENGTH);
  return distinctiveLines
    .filter((line) => readmeMarkdown.includes(line))
    .map((line) => `duplicates frame wording from board brief instead of pointing to it: ${line}`);
}

function proseLinesOutsideCodeBlocks(markdown) {
  const lines = [];
  let inCode = false;
  for (const line of markdown.split('\n')) {
    if (/^```/.test(line.trim())) {
      inCode = !inCode;
    } else if (!inCode) {
      lines.push(line);
    }
  }
  return lines;
}

/**
 * @param {Array<{ path: string, text: string }>} files Markdown files, by path relative to the package
 * @param {(file: string) => boolean} exists whether a path relative to the package names a file or folder
 * @returns {string[]} a finding for each relative link, outside code, whose target does not exist
 */
export function brokenLinks(files, exists) {
  return files.flatMap(({ path: file, text }) => relativeLinks(withoutCode(text))
    .filter((target) => !exists(linkedPath(file, target)))
    .map((target) => `${file} links to ${target}, which does not exist`));
}

function commandOf(usage) {
  return usage.split(' ')[0];
}

function flagsIn(form) {
  return new Set(form.match(/--[a-z][a-z-]*/g) ?? []);
}

function invocationsIn(line, commands) {
  return [...line.matchAll(/node \S*\/([a-z-]+)\.mjs((?: [^"\n)]*)?)/g)]
    .filter(([, command]) => commands.includes(command))
    .map(([text, command, args]) => ({ text, command, args: args.trim().split(/\s+/).filter(Boolean) }));
}

function invocationFinding({ text, command, args }, { usage, subcommands }) {
  const [first] = args;
  if (subcommands !== undefined && (first === undefined || first === '*' || first === '--help')) return undefined;
  if (subcommands !== undefined && !(first in subcommands)) return `runs ${command} with ${first}, which is not one of its subcommands: ${text}`;
  const [name, form, given] = subcommands === undefined ? [command, usage, args] : [`${command} ${first}`, subcommands[first].arguments, args.slice(1)];
  const unknown = given.filter((arg) => arg.startsWith('--') && arg !== '--help' && !flagsIn(form).has(arg));
  return unknown.length === 0 ? undefined : `runs ${name} with ${unknown.join(', ')}, which it does not take: ${text}`;
}

function codeBlocks(markdown) {
  const blocks = [];
  let open;
  for (const line of markdown.split('\n')) {
    const fence = line.trim().match(/^```(\S*)/);
    if (fence && open === undefined) open = { language: fence[1], lines: [] };
    else if (fence) [blocks[blocks.length], open] = [open, undefined];
    else if (open !== undefined) open.lines.push(line.trim());
  }
  return blocks;
}

function tableCodeCells(markdown) {
  return markdown.split('\n')
    .filter((line) => line.trimStart().startsWith('|'))
    .flatMap((line) => [...line.matchAll(/\|\s*`([^`]+)`\s*(?=\|)/g)].map((match) => match[1]));
}

function withoutCode(markdown) {
  return markdown.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

function relativeLinks(text) {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]).filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('#'));
}

function linkedPath(file, target) {
  const [withoutAnchor] = target.split('#');
  const fromRoot = withoutAnchor.startsWith('/');
  const joined = fromRoot ? withoutAnchor.slice(1) : path.posix.join(path.posix.dirname(file), withoutAnchor);
  return path.posix.normalize(joined).replace(/\/$/, '');
}
