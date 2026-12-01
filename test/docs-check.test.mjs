import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brokenLinks, commandFormFindings, documentedCommandForms, helpCommandForms, invocationFindings, jsonBlockFindings } from '../scripts/docs-check.mjs';

const COMMANDS = ['board', 'board-receive', 'board-read'];
const BOARD_HELP = {
  usage: 'board <subcommand> [arguments]',
  subcommands: { post: { arguments: '--from <id> --to <id> [--reply-to <msg>] <text>' }, facts: { arguments: '<msg>' }, forward: { arguments: '[--watch <ms>]' } },
};
const RECEIVE_HELP = { usage: 'board-receive --as <id> --harness <name> [--timeout <ms>]' };
const READ_HELP = { usage: 'board-read --as <id> --harness <name>' };
const HELPS = { board: BOARD_HELP, 'board-receive': RECEIVE_HELP, 'board-read': READ_HELP };

test("the forms a command's help gives are its usage and each subcommand with its arguments", () => {
  assert.deepEqual(helpCommandForms([BOARD_HELP, READ_HELP]).sort(), [
    'board <subcommand> [arguments]',
    'board facts <msg>',
    'board forward [--watch <ms>]',
    'board post --from <id> --to <id> [--reply-to <msg>] <text>',
    'board-read --as <id> --harness <name>',
  ]);
});

test("a document's command forms are the code lines and backticked table cells that start with a command's name, and nothing else", () => {
  const readme = [
    '# Title',
    'Run `board facts <msg>` in prose, which is not a form.',
    '| Subcommand | Prints |',
    '| --- | --- |',
    '| `board post --from <id> --to <id> <text>` | `{ "id" }` |',
    '```sh',
    'board-read --as <id> --harness <harness>',
    'node /path/to/dist/board.mjs forward',
    '```',
  ].join('\n');
  assert.deepEqual(documentedCommandForms(readme, COMMANDS).sort(), ['board post --from <id> --to <id> <text>', 'board-read --as <id> --harness <harness>']);
});

test('a form the documents give that no help gives, and one the help gives that no document does, are each a finding', () => {
  const findings = commandFormFindings(['board post --from <id> <text>', 'board facts <msg>'], ['board post --from <id> --to <id> <text>', 'board facts <msg>']);
  assert.deepEqual(findings, [
    'documented, but no command gives it: board post --from <id> <text>',
    'given by a command, but not documented: board post --from <id> --to <id> <text>',
  ]);
  assert.deepEqual(commandFormFindings(['board facts <msg>'], ['board facts <msg>']), []);
});

test('a command a document runs, in a code line or inside a JSON string, must name a subcommand and flags its command gives', () => {
  const readme = [
    '```sh',
    'node /path/to/agent-board/dist/board.mjs forwad --watch 200',
    'node /path/to/agent-board/dist/board.mjs forward --watch 200',
    'node /path/to/agent-board/dist/board.mjs post --from run/a --to run/b --reply <id> \'hi\'',
    '```',
    '```json',
    '{ "command": "node /path/to/agent-board/dist/board-receive.mjs --as run/a --harnes claude", "allow": ["Bash(node /p/dist/board.mjs post *)"] }',
    '```',
  ].join('\n');
  assert.deepEqual(invocationFindings(readme, HELPS), [
    'runs board with forwad, which is not one of its subcommands: node /path/to/agent-board/dist/board.mjs forwad --watch 200',
    "runs board post with --reply, which it does not take: node /path/to/agent-board/dist/board.mjs post --from run/a --to run/b --reply <id> 'hi'",
    'runs board-receive with --harnes, which it does not take: node /path/to/agent-board/dist/board-receive.mjs --as run/a --harnes claude',
  ]);
});

test('a JSON code block must parse, and one holding a grants table must be a table the board takes', () => {
  const readme = [
    '```json',
    '{ "members": { "run/a": { "address": ["run/b"] } } }',
    '```',
    '```json',
    '{ "members": { "run/a": { "address": ["run/b"] }, }',
    '```',
    '```json',
    '{ "members": { "run/a": { "adress": ["run/b"] } } }',
    '```',
  ].join('\n');
  const parseGrants = (table) => {
    if (Object.values(table.members).some((member) => !('address' in member))) throw new Error('a member names no address');
  };
  const findings = jsonBlockFindings(readme, parseGrants);
  assert.equal(findings.length, 2);
  assert.match(findings[0], /^a JSON block does not parse: /);
  assert.equal(findings[1], 'a grants table the board refuses: a member names no address');
});

test('a relative link to nothing is broken; a web link, an anchor, a folder, a link from the root and a link in code are not', () => {
  const files = [{ path: 'docs/guide.md', text: '[up](../README.md) [gone](missing.md) [web](https://example.com) [here](#top) [part](../README.md#use) [specs](../specs/) [root](/README.md) `[x](nowhere.md)`' }];
  const exists = (file) => ['README.md', 'specs'].includes(file);
  assert.deepEqual(brokenLinks(files, exists), ['docs/guide.md links to missing.md, which does not exist']);
});

test('a subcommand that takes no arguments is given as its name alone', () => {
  assert.deepEqual(helpCommandForms([{ usage: 'board <subcommand> [arguments]', subcommands: { keep: { arguments: '' } } }]), ['board <subcommand> [arguments]', 'board keep']);
});
