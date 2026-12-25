import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { harnessContractFindings } from '../scripts/harness-contract-check.mjs';

/** Two harness rows, each mapping its turn's events, as the harness table holds them. */
const ROWS = {
  alpha: { events: { Begin: 'turn-started', Tool: 'in-turn', End: 'turn-ended' } },
  beta: { events: { start: 'turn-started', end: 'turn-ended' } },
};
/** A section of the harness contract for the row `row`, its event table holding `lines`. */
const contractSection = (title, row, lines) => [`## ${title} (\`${row}\`)`, '', '| Event | Meaning |', '| --- | --- |', ...lines, '', '- **Door:** a door.', ''].join('\n');
const ALPHA = ['| `Opened` | arms the receiver; a new run starts |', '| `Begin` | turn-started; writes the read |', '| `Tool` | in-turn |', '| `End` | turn-ended |'];
const BETA = ['| `start` | turn-started |', '| `end` | turn-ended; ends the receiver |'];
const contract = (alpha = ALPHA, beta = BETA) => ['# The harness contract', '', contractSection('Alpha Code', 'alpha', alpha), contractSection('beta', 'beta', beta), '## What a new harness must offer', '', '| Requirement | Row field |', '| --- | --- |', '| Events that mark a turn | `events` |'].join('\n');

test("A30 a harness contract whose section for each row says what each event in the row's map means, and gives an event no other turn meaning, is no finding", () => {
  assert.deepEqual(harnessContractFindings(contract(), ROWS), []);
});

test("A30 a harness contract that omits an event a row maps, or gives it another meaning, is a finding naming the row, the event and its meaning", () => {
  assert.deepEqual(harnessContractFindings(contract(ALPHA.filter((line) => !line.includes('`Tool`'))), ROWS), ['the section for the "alpha" row does not say that its Tool means in-turn']);
  assert.deepEqual(harnessContractFindings(contract(ALPHA, ['| `start` | in-turn |', BETA[1]]), ROWS), ['the section for the "beta" row does not say that its start means turn-started', 'the section for the "beta" row says that its start means in-turn, which its row does not map']);
});

test("A30 a harness contract that gives an event its row maps a meaning in words of its own, not the row's meaning, is a finding", () => {
  const inWords = ALPHA.map((line) => (line.includes('`Tool`') ? '| `Tool` | renews the turn\'s claim |' : line));
  assert.deepEqual(harnessContractFindings(contract(inWords), ROWS), ['the section for the "alpha" row does not say that its Tool means in-turn']);
});

test('A30 a harness contract that names a turn event no row maps is a finding naming the row and the event', () => {
  assert.deepEqual(harnessContractFindings(contract([...ALPHA, '| `Compact` | in-turn |']), ROWS), ['the section for the "alpha" row says that its Compact means in-turn, which its row does not map']);
});

test('A30 a harness contract with no section for a row, or with a section for a row there is not, is a finding naming it', () => {
  const withoutBeta = contract().replace(contractSection('beta', 'beta', BETA), '');
  assert.deepEqual(harnessContractFindings(withoutBeta, ROWS), ['there is no section for the "beta" row']);
  const withGamma = `${contract()}\n${contractSection('Gamma', 'gamma', ['| `go` | turn-started |'])}`;
  assert.deepEqual(harnessContractFindings(withGamma, ROWS), ['there is a section for the "gamma" row, which the harness table does not hold']);
});

test("A30 a new harness's requirements that name a row field the harness table does not hold, or leave out one it holds, are a finding naming the field", () => {
  const naming = (fields) => contract().replace('| Events that mark a turn | `events` |', `| Events that mark a turn | ${fields} |`);
  assert.deepEqual(harnessContractFindings(naming('`events`, `prompt`'), ROWS), ['the requirements of a new harness name the row field "prompt", which no row holds']);
  const withRead = { alpha: { ...ROWS.alpha, read: {} }, beta: { ...ROWS.beta, read: {} } };
  assert.deepEqual(harnessContractFindings(naming('`events`'), withRead), ['the requirements of a new harness do not name the row field "read"']);
});
