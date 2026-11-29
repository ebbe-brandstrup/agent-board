#!/usr/bin/env node
/**
 * Runs the document checks on this package: `node --run check:docs`. Prints each finding on
 * standard error and exits 1 where there is one, 0 where the documents hold.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brokenLinks, commandFormFindings, documentedCommandForms, helpCommandForms } from './docs-check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COMMANDS = ['board', 'board-receive', 'board-read'];
const COMMAND_DOCUMENTS = ['README.md'];
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', 'dist']);

const helps = COMMANDS.map((name) => JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'bin', `${name}.mjs`), '--help'], { encoding: 'utf8' })));
const documented = COMMAND_DOCUMENTS.flatMap((file) => documentedCommandForms(readFileSync(path.join(ROOT, file), 'utf8')));
const markdown = markdownFiles(ROOT).map((file) => ({ path: path.relative(ROOT, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') }));
const isFile = (file) => existsSync(path.join(ROOT, file)) && statSync(path.join(ROOT, file)).isFile();

const findings = [...commandFormFindings(documented, helpCommandForms(helps)), ...brokenLinks(markdown, isFile)];
for (const finding of findings) console.error(finding);
process.exit(findings.length > 0 ? 1 : 0);

function markdownFiles(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIPPED_FOLDERS.has(entry.name) ? [] : markdownFiles(path.join(folder, entry.name));
    return entry.name.endsWith('.md') ? [path.join(folder, entry.name)] : [];
  });
}
