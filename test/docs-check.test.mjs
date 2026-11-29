import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brokenLinks, commandFormFindings, documentedCommandForms, helpCommandForms } from '../scripts/docs-check.mjs';

const BOARD_HELP = {
  usage: 'board <subcommand> [arguments]',
  subcommands: { post: { arguments: '--from <id> --to <id> <text>' }, facts: { arguments: '<msg>' } },
};
const SINGLE_HELP = { usage: 'board-read --as <id> --harness <harness>' };

test("the forms a command's help gives are its usage and each subcommand with its arguments", () => {
  assert.deepEqual(helpCommandForms([BOARD_HELP, SINGLE_HELP]).sort(), [
    'board <subcommand> [arguments]',
    'board facts <msg>',
    'board post --from <id> --to <id> <text>',
    'board-read --as <id> --harness <harness>',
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
  assert.deepEqual(documentedCommandForms(readme).sort(), ['board post --from <id> --to <id> <text>', 'board-read --as <id> --harness <harness>']);
});

test('a form the documents give that no help gives, and one the help gives that no document does, are each a finding', () => {
  const findings = commandFormFindings(['board post --from <id> <text>', 'board facts <msg>'], ['board post --from <id> --to <id> <text>', 'board facts <msg>']);
  assert.deepEqual(findings, [
    'documented, but no command gives it: board post --from <id> <text>',
    'given by a command, but not documented: board post --from <id> --to <id> <text>',
  ]);
  assert.deepEqual(commandFormFindings(['board facts <msg>'], ['board facts <msg>']), []);
});

test('a relative link to a file that does not exist is broken; a web link, an anchor and a link that resolves are not', () => {
  const files = [{ path: 'docs/guide.md', text: '[up](../README.md) [gone](missing.md) [web](https://example.com) [here](#top) [part](../README.md#use)' }];
  const exists = (file) => file === 'README.md';
  assert.deepEqual(brokenLinks(files, exists), ['docs/guide.md links to missing.md, which does not exist']);
});
