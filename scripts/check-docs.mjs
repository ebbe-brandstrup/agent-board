#!/usr/bin/env node
/**
 * Runs the document checks: `node --run check:docs` checks this package's documents;
 * `node scripts/check-docs.mjs <folder>` checks the Markdown under another folder against this
 * package's commands, and its `HARNESSES.md`, where it has one, against this package's harness
 * rows. Prints each finding on standard error and exits 1 where there is one, 0 where the
 * documents hold.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_RECIPE_INPUT, agyLaunchRecipe } from '../src/agy/permissions.mjs';
import { frameWording } from '../src/agy/member-brief.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { COMMANDS } from './commands.mjs';
import { argumentsFor } from '../src/forms.mjs';
import { RECEIVE } from '../src/receiver/commands.mjs';
import { CAPABILITIES, CLAUDE_HOOK_TIMEOUT_LIMIT_S, HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { agyRecipeFindings, brokenLinks, claudeHookFindings, commandFormFindings, documentedCommandForms, frameWordingFindings, helpCommandForms, invocationFindings, jsonBlockFindings, supervisedForwarderFindings } from './docs-check.mjs';
import { capabilityFindings, harnessContractFindings, testTitlesIn } from './harness-contract-check.mjs';
import { DEFAULT_LEASES } from '../src/timing.mjs';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const ROOT = path.resolve(process.argv[2] ?? PACKAGE);
const COMMAND_DOCUMENT = 'docs/cli-reference.md';
const HARNESS_DOCUMENT = 'docs/harnesses.md';
const HARNESS_CONTRACT = 'HARNESSES.md';
const SKIPPED_FOLDERS = new Set(['.git', '.lavish', 'node_modules', 'dist']);
const TEST_FILE = /\.(?:test|integration|flow)\.mjs$/;
const CLAUDE_RECEIVER = { limit: CLAUDE_HOOK_TIMEOUT_LIMIT_S, receiverArguments: (args) => argumentsFor(RECEIVE.form, args) };

const helps = Object.fromEntries(COMMANDS.map((name) => [name, helpOf(name)]));
const markdown = markdownFiles(ROOT).map((file) => ({ path: path.relative(ROOT, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') }));
const commandDocument = markdown.find(({ path: file }) => file === COMMAND_DOCUMENT)?.text ?? '';
const harnessDocument = markdown.find(({ path: file }) => file === HARNESS_DOCUMENT)?.text ?? '';
const harnessContract = markdown.find(({ path: file }) => file === HARNESS_CONTRACT);

const testTitles = testFiles(path.join(PACKAGE, 'test')).flatMap((file) => testTitlesIn(readFileSync(file, 'utf8')));

const findings = [
  ...commandFormFindings(documentedCommandForms(commandDocument, COMMANDS), helpCommandForms(Object.values(helps))),
  ...agyRecipeFindings(harnessDocument, agyLaunchRecipe(EXAMPLE_RECIPE_INPUT)).map((finding) => `${HARNESS_DOCUMENT}: ${finding}`),
  ...frameWordingFindings(harnessDocument, frameWording()).map((finding) => `${HARNESS_DOCUMENT}: ${finding}`),
  ...markdown.flatMap(({ path: file, text }) => [...invocationFindings(text, helps), ...supervisedForwarderFindings(text, { forwarderLease: DEFAULT_LEASES.forwarder }), ...jsonBlockFindings(text, (table) => grantsFrom(table).faults.map(({ why }) => why)), ...claudeHookFindings(text, CLAUDE_RECEIVER)].map((finding) => `${file}: ${finding}`)),
  ...brokenLinks(markdown, (file) => existsSync(path.join(ROOT, file))),
  ...capabilityFindings(HARNESS_ROWS, CAPABILITIES, testTitles).map((finding) => `HARNESS_ROWS: ${finding}`),
  ...(harnessContract === undefined ? [] : harnessContractFindings(harnessContract.text, HARNESS_ROWS).map((finding) => `${HARNESS_CONTRACT}: ${finding}`)),
];
for (const finding of findings) console.error(finding);
process.exit(findings.length > 0 ? 1 : 0);

/** A command's `--help` value, which a command a harness runs prints on standard error, its standard output being the harness's. */
function helpOf(name) {
  const { stdout, stderr } = spawnSync(process.execPath, [path.join(PACKAGE, 'bin', `${name}.mjs`), '--help'], { encoding: 'utf8' });
  return JSON.parse(stdout === '' ? stderr : stdout);
}

function markdownFiles(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIPPED_FOLDERS.has(entry.name) ? [] : markdownFiles(path.join(folder, entry.name));
    return entry.name.endsWith('.md') ? [path.join(folder, entry.name)] : [];
  });
}

function testFiles(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return testFiles(path.join(folder, entry.name));
    return TEST_FILE.test(entry.name) ? [path.join(folder, entry.name)] : [];
  });
}
