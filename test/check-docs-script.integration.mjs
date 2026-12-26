import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHECK = fileURLToPath(new URL('../scripts/check-docs.mjs', import.meta.url));
/** The user documents and what they link to, each linking only among them, and the harness contract. */
const DOCUMENTS = ['docs', 'HARNESSES.md', 'KNOWN_LIMITATIONS.md', 'TECH_DEBT.md', 'TESTING.md'];

function documentsFolder(t) {
  const folder = mkdtempSync(path.join(tmpdir(), 'check-docs-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of DOCUMENTS) cpSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), path.join(folder, name), { recursive: true });
  return folder;
}

test("documents that hold pass the check, exiting 0 with nothing on standard error", (t) => {
  const { status, stderr } = spawnSync(process.execPath, [CHECK, documentsFolder(t)], { encoding: 'utf8' });
  assert.deepEqual([status, stderr], [0, '']);
});

test('a document that breaks a check fails it, exiting 1 and naming the document and what broke', (t) => {
  const folder = documentsFolder(t);
  writeFileSync(path.join(folder, 'GUIDE.md'), 'See [the notes](NOTES.md).\n\n```sh\nnode /path/to/dist/board.mjs forwad\n```\n');
  const contract = path.join(folder, 'HARNESSES.md');
  writeFileSync(contract, readFileSync(contract, 'utf8').replace(/^\| `PreInvocation` \|.*\n/m, ''));
  const { status, stderr } = spawnSync(process.execPath, [CHECK, folder], { encoding: 'utf8' });
  assert.equal(status, 1);
  assert.deepEqual(stderr.trimEnd().split('\n').sort(), [
    'GUIDE.md links to NOTES.md, which does not exist',
    'GUIDE.md: runs board with forwad, which is not one of its subcommands: node /path/to/dist/board.mjs forwad',
    'HARNESSES.md: the section for the "agy" row does not say that its PreInvocation means turn-started',
  ]);
});
