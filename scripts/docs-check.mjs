import path from 'node:path';

/**
 * The checks on this package's documents that a change to the documents alone can break: the
 * command forms they give against the forms the commands' help gives, and their relative links.
 * Pure: each takes text and answers findings, one sentence each, empty where the documents hold.
 */

const COMMAND_NAMES = ['board', 'board-receive', 'board-read'];

/**
 * @param {Array<{ usage: string, subcommands?: Record<string, { arguments: string }> }>} helps each command's `--help` value
 * @returns {string[]} every form the commands give: each usage, and each subcommand with its arguments
 */
export function helpCommandForms(helps) {
  return helps.flatMap(({ usage, subcommands = {} }) => [
    usage,
    ...Object.entries(subcommands).map(([name, { arguments: args }]) => `${usage.split(' ')[0]} ${name} ${args}`),
  ]);
}

/**
 * @param {string} markdown
 * @returns {string[]} the command forms the document gives: lines of its code blocks, and backticked
 *   table cells, that start with a command's name
 */
export function documentedCommandForms(markdown) {
  return [...codeLines(markdown), ...tableCodeCells(markdown)].filter(isCommandForm);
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
 * @param {Array<{ path: string, text: string }>} files Markdown files, by path relative to the package
 * @param {(file: string) => boolean} exists whether a path relative to the package names a file
 * @returns {string[]} a finding for each relative link whose target does not exist
 */
export function brokenLinks(files, exists) {
  return files.flatMap(({ path: file, text }) => relativeLinks(text)
    .filter((target) => !exists(path.posix.normalize(path.posix.join(path.posix.dirname(file), target.split('#')[0]))))
    .map((target) => `${file} links to ${target}, which does not exist`));
}

function codeLines(markdown) {
  const lines = [];
  let inCode = false;
  for (const line of markdown.split('\n')) {
    if (line.trimStart().startsWith('```')) inCode = !inCode;
    else if (inCode) lines.push(line.trim());
  }
  return lines;
}

function tableCodeCells(markdown) {
  return markdown.split('\n')
    .filter((line) => line.trimStart().startsWith('|'))
    .flatMap((line) => [...line.matchAll(/\|\s*`([^`]+)`\s*(?=\|)/g)].map((match) => match[1]));
}

function isCommandForm(text) {
  return COMMAND_NAMES.includes(text.split(' ')[0]);
}

function relativeLinks(text) {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]).filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('#'));
}
