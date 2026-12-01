import path from 'node:path';

/**
 * The checks on this package's documents that a change to the documents alone can break: the
 * command forms they give against the forms the commands' help gives, the commands they show a
 * reader running, their JSON examples, and their relative links. Pure: each takes text and answers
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
 * and every flag must be ones the command gives. Values are not checked.
 *
 * @param {string} markdown
 * @param {Record<string, { usage: string, subcommands?: Record<string, { arguments: string }> }>} helps each command's `--help` value, by its name
 * @returns {string[]} a finding for each subcommand or flag the command does not give
 */
export function invocationFindings(markdown, helps) {
  return codeBlocks(markdown).flatMap(({ lines }) => lines.flatMap((line) => invocationsIn(line, Object.keys(helps))))
    .flatMap((invocation) => invocationFinding(invocation, helps[invocation.command]) ?? []);
}

/**
 * @param {string} markdown
 * @param {(table: unknown) => unknown} parseGrants the board's own reading of a grants table, which throws on a table it refuses
 * @returns {string[]} a finding for each `json` code block that does not parse, and each grants table, one with `members`, the board refuses
 */
export function jsonBlockFindings(markdown, parseGrants) {
  return codeBlocks(markdown).filter(({ language }) => language === 'json').flatMap(({ lines }) => {
    let value;
    try {
      value = JSON.parse(lines.join('\n'));
    } catch (error) {
      return [`a JSON block does not parse: ${error.message}`];
    }
    if (value === null || typeof value !== 'object' || !('members' in value)) return [];
    try {
      parseGrants(value);
      return [];
    } catch (error) {
      return [`a grants table the board refuses: ${error.message}`];
    }
  });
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
