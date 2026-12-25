import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { agyNotOfferedSurfacesFindings, capabilityFindings, harnessContractFindings, testTitlesIn } from '../scripts/harness-contract-check.mjs';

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

const CAPS = ['woken-idle', 'woken-busy'];
const TITLES = ['CAP1 an exit row wakes idle', 'CAP2 a busy session is woken', 'A10 something else'];
const CAP_ROWS = {
  alpha: {
    events: ROWS.alpha.events,
    capabilities: {
      'woken-idle': { kind: 'events', proofs: ['CAP1'] },
      'woken-busy': { kind: 'instructed', proofs: ['CAP2'] },
    },
  },
  beta: {
    events: ROWS.beta.events,
    capabilities: {
      'woken-idle': { kind: 'events', proofs: ['CAP1'] },
      'woken-busy': { offered: false, reason: 'no mid-turn wake' },
    },
  },
};

test('A2 a row that omits a capability in the capability table is a finding naming the row and capability', () => {
  assert.deepEqual(capabilityFindings(CAP_ROWS, CAPS, TITLES), []);
  const silent = { ...CAP_ROWS, beta: { ...CAP_ROWS.beta, capabilities: { 'woken-idle': { kind: 'events', proofs: ['CAP1'] } } } };
  assert.deepEqual(capabilityFindings(silent, CAPS, TITLES), ['the "beta" row does not state capability "woken-busy"']);
});

test('A3 a not-offered capability without a non-empty reason, or an offered capability with an unknown mechanism kind, is a finding', () => {
  const noReason = { ...CAP_ROWS, beta: { ...CAP_ROWS.beta, capabilities: { ...CAP_ROWS.beta.capabilities, 'woken-busy': { offered: false, reason: '   ' } } } };
  assert.deepEqual(capabilityFindings(noReason, CAPS, TITLES), ['the "beta" row marks capability "woken-busy" not offered without a reason']);
  const badKind = { ...CAP_ROWS, alpha: { ...CAP_ROWS.alpha, capabilities: { ...CAP_ROWS.alpha.capabilities, 'woken-idle': { kind: 'offered', proofs: ['CAP1'] } } } };
  assert.deepEqual(capabilityFindings(badKind, CAPS, TITLES), ['the "alpha" row gives capability "woken-idle" mechanism kind "offered", which is not one of events, instructed, stated, launch-rules']);
});

test('A4 an offered capability with no proofs, or naming a criterion id no test title carries as a whole token, is a finding', () => {
  const noProof = { ...CAP_ROWS, alpha: { ...CAP_ROWS.alpha, capabilities: { ...CAP_ROWS.alpha.capabilities, 'woken-idle': { kind: 'events', proofs: [] } } } };
  assert.deepEqual(capabilityFindings(noProof, CAPS, TITLES), ['the "alpha" row offers capability "woken-idle" with no proof']);
  const missingProof = { ...CAP_ROWS, alpha: { ...CAP_ROWS.alpha, capabilities: { ...CAP_ROWS.alpha.capabilities, 'woken-idle': { kind: 'events', proofs: ['CAP99'] } } } };
  assert.deepEqual(capabilityFindings(missingProof, CAPS, TITLES), ['the "alpha" row\'s proof "CAP99" for capability "woken-idle" is carried by no test title']);
  const partialToken = { ...CAP_ROWS, alpha: { ...CAP_ROWS.alpha, capabilities: { ...CAP_ROWS.alpha.capabilities, 'woken-idle': { kind: 'events', proofs: ['A1'] } } } };
  assert.deepEqual(capabilityFindings(partialToken, CAPS, TITLES), ['the "alpha" row\'s proof "A1" for capability "woken-idle" is carried by no test title']);
});

test('A4 testTitlesIn extracts string literal titles from test() calls and ignores comments, quoted text and regex .test() calls', () => {
  const source = [
    "test('SYN1 single quoted title', () => {});",
    'test("SYN2 double \\"quoted\\" title", async () => {});',
    'test(`SYN3 template title`, () => {});',
    "// test('SYN4 commented out', () => {});",
    'const sample = "test(\'SYN5 inside string\')";',
    'if (/foo/.test("A99 not a test")) {}',
  ].join('\n');
  assert.deepEqual(testTitlesIn(source), ['SYN1 single quoted title', 'SYN2 double "quoted" title', 'SYN3 template title']);
});

const CAP_TABLE = [
  '## Capabilities',
  '',
  '| Capability | `alpha` | `beta` |',
  '| --- | --- | --- |',
  '| `woken-idle` | `events` | `events` |',
  '| `woken-busy` | `instructed` | `not offered` |',
].join('\n');

const capContract = (capSection = CAP_TABLE) => [
  contract().replace('| Events that mark a turn | `events` |', '| Events that mark a turn | `events`, `capabilities` |'),
  '',
  capSection,
].join('\n');

test('A5 a harness contract whose Capabilities table matches every row is no finding, and one that omits or disagrees on a capability is a finding', () => {
  assert.deepEqual(harnessContractFindings(capContract(), CAP_ROWS), []);
  const omitted = CAP_TABLE.replace('| `woken-busy` | `instructed` | `not offered` |', '');
  assert.deepEqual(harnessContractFindings(capContract(omitted), CAP_ROWS), [
    'the capabilities table does not state "woken-busy" for the "alpha" row',
    'the capabilities table does not state "woken-busy" for the "beta" row',
  ]);
  const wrongKind = CAP_TABLE.replace('| `woken-busy` | `instructed` | `not offered` |', '| `woken-busy` | `events` | `events` |');
  assert.deepEqual(harnessContractFindings(capContract(wrongKind), CAP_ROWS), [
    'the capabilities table says "woken-busy" for the "alpha" row is "events", but its row says "instructed"',
    'the capabilities table says "woken-busy" for the "beta" row is "events", but its row says "not offered"',
  ]);
});

const agySection = (notOffered) => [
  '## agy (`agy`)',
  '',
  '| Event | Meaning |',
  '| --- | --- |',
  '| `PreInvocation` | turn-started |',
  '',
  `- **Not offered:** ${notOffered}`,
  '',
].join('\n');

test('A26a agyNotOfferedSurfacesFindings passes when both desktop app/IDE and /swarm are stated with reasons, and fails when either is omitted', () => {
  const both = agySection(
    "the Antigravity desktop app and IDE (no hooks the board can use — act-only through `board`);\n  a command outside the session that wakes it (`/swarm` is agy's internal\n  orchestration of forked workers with no outside producer).",
  );
  assert.deepEqual(agyNotOfferedSurfacesFindings(both), []);

  const missingDesktopIde = agySection(
    "a command outside the session that wakes it (`/swarm` is agy's internal orchestration of forked workers with no outside producer).",
  );
  assert.deepEqual(agyNotOfferedSurfacesFindings(missingDesktopIde), [
    'the section for the "agy" row does not state that the Antigravity desktop app and IDE are not offered, with the reason',
  ]);

  const missingSwarm = agySection(
    'the Antigravity desktop app and IDE (no hooks the board can use — act-only through `board`).',
  );
  assert.deepEqual(agyNotOfferedSurfacesFindings(missingSwarm), [
    'the section for the "agy" row does not state that agy\'s /swarm is not offered, with the reason',
  ]);

  const missingReasons = agySection('the Antigravity desktop app and IDE; `/swarm`.');
  assert.deepEqual(agyNotOfferedSurfacesFindings(missingReasons), [
    'the section for the "agy" row does not state that the Antigravity desktop app and IDE are not offered, with the reason',
    'the section for the "agy" row does not state that agy\'s /swarm is not offered, with the reason',
  ]);
});
