import { MECHANISM_KINDS } from '../src/receiver/harness-rows.mjs';

/**
 * The harness contract, `HARNESSES.md`, names each harness row in a section of its own, a `##`
 * heading that names the row in backticks, and says in that section's event table what each of the
 * harness's events means. An event whose meaning cell begins with a turn meaning (`turn-started`,
 * `in-turn`, `turn-ended`) is a turn event; any other event in the table, such as one that arms the
 * receiver, is not judged. Its "What a new harness must offer" table names, in its last column, every
 * field a row holds, and no other. Where rows carry `capabilities`, its `## Capabilities` table
 * names every capability and harness row and matches each row's mechanism kind or `not offered`.
 *
 * @param {string} markdown the harness contract
 * @param {Record<string, { events: Record<string, string>, capabilities?: Record<string, object> }>} rows the harness table
 * @returns {string[]} findings
 */
export function harnessContractFindings(markdown, rows) {
  const sections = harnessSections(markdown);
  return [
    ...Object.keys(rows).filter((row) => !sections.has(row)).map((row) => `there is no section for the ${JSON.stringify(row)} row`),
    ...[...sections.keys()].filter((row) => !Object.hasOwn(rows, row)).map((row) => `there is a section for the ${JSON.stringify(row)} row, which the harness table does not hold`),
    ...[...sections].filter(([row]) => Object.hasOwn(rows, row)).flatMap(([row, said]) => turnEventFindings(row, rows[row].events, said)),
    ...rowFieldFindings(requiredFields(markdown), new Set(Object.values(rows).flatMap(Object.keys))),
    ...capabilityTableFindings(markdown, rows),
    ...(Object.hasOwn(rows, 'agy') ? agyNotOfferedSurfacesFindings(markdown) : []),
  ];
}

const AGY_SECTION_HEADING = /^## [^\n]*`agy`[^\n]*$/m;
const NOT_OFFERED_BULLET = /(?:^|\n)- \*\*Not offered:\*\*([\s\S]*?)(?=\n(?:- \*\*|## )|$)/;

/**
 * Checks that the `## agy (\`agy\`)` section of `HARNESSES.md` states both not-offered surfaces
 * with their reasons under `Not offered:`:
 * 1. Antigravity desktop app and IDE (no hooks / act-only).
 * 2. agy's own `/swarm` (internal workers / no outside producer).
 *
 * @param {string} markdown
 * @returns {string[]}
 */
export function agyNotOfferedSurfacesFindings(markdown) {
  const headingMatch = markdown.match(AGY_SECTION_HEADING);
  const section = headingMatch === null ? '' : markdown.slice(headingMatch.index + headingMatch[0].length).split('\n## ')[0];
  const notOffered = (section.match(NOT_OFFERED_BULLET)?.[1] ?? '').replace(/\s+/g, ' ');
  const findings = [];
  const hasDesktopAndIde = /\bdesktop app\b/i.test(notOffered) && /\bIDE\b/.test(notOffered);
  const hasDesktopIdeReason = /\bno hooks?\b/i.test(notOffered) || /\bact-only\b/i.test(notOffered);
  if (!hasDesktopAndIde || !hasDesktopIdeReason) {
    findings.push('the section for the "agy" row does not state that the Antigravity desktop app and IDE are not offered, with the reason');
  }
  const hasSwarm = /\/swarm\b/.test(notOffered);
  const hasSwarmReason = /\binternal\b/i.test(notOffered) && (/\bworkers?\b/i.test(notOffered) || /\bno outside producer\b/i.test(notOffered));
  if (!hasSwarm || !hasSwarmReason) {
    findings.push('the section for the "agy" row does not state that agy\'s /swarm is not offered, with the reason');
  }
  return findings;
}

/**
 * Checks every harness row's `capabilities` against `capabilities` and the collected `testTitles`:
 * - A row silent on any capability in `capabilities` is a finding.
 * - A `{ offered: false }` capability with no non-empty `reason` is a finding.
 * - An offered capability with an invalid/missing `kind` (not in `mechanismKinds`) is a finding.
 * - An offered capability with empty/missing `proofs`, or naming a criterion id not carried as a
 *   whole token by any title in `testTitles`, is a finding.
 *
 * @param {Record<string, { capabilities?: Record<string, { offered?: boolean, reason?: string, kind?: string, proofs?: string[] }> }>} rows
 * @param {readonly string[]} capabilities
 * @param {readonly string[]} testTitles
 * @param {readonly string[]} [mechanismKinds]
 * @returns {string[]}
 */
export function capabilityFindings(rows, capabilities, testTitles, mechanismKinds = MECHANISM_KINDS) {
  const findings = [];
  for (const [rowName, row] of Object.entries(rows)) {
    const rowCaps = row?.capabilities;
    for (const cap of capabilities) {
      if (!rowCaps || typeof rowCaps !== 'object' || !Object.hasOwn(rowCaps, cap) || rowCaps[cap] == null || typeof rowCaps[cap] !== 'object') {
        findings.push(`the ${JSON.stringify(rowName)} row does not state capability ${JSON.stringify(cap)}`);
        continue;
      }
      const entry = rowCaps[cap];
      if (entry.offered === false) {
        if (typeof entry.reason !== 'string' || entry.reason.trim().length === 0) {
          findings.push(`the ${JSON.stringify(rowName)} row marks capability ${JSON.stringify(cap)} not offered without a reason`);
        }
        continue;
      }
      if (typeof entry.kind !== 'string' || !mechanismKinds.includes(entry.kind)) {
        findings.push(`the ${JSON.stringify(rowName)} row gives capability ${JSON.stringify(cap)} mechanism kind ${JSON.stringify(entry.kind)}, which is not one of ${mechanismKinds.join(', ')}`);
      }
      if (!Array.isArray(entry.proofs) || entry.proofs.length === 0) {
        findings.push(`the ${JSON.stringify(rowName)} row offers capability ${JSON.stringify(cap)} with no proof`);
      } else {
        for (const proof of entry.proofs) {
          if (typeof proof !== 'string' || proof.trim().length === 0) {
            findings.push(`the ${JSON.stringify(rowName)} row offers capability ${JSON.stringify(cap)} with an invalid proof ${JSON.stringify(proof)}`);
          } else {
            const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(proof)}(?![A-Za-z0-9])`);
            if (!testTitles.some((title) => pattern.test(title))) {
              findings.push(`the ${JSON.stringify(rowName)} row's proof ${JSON.stringify(proof)} for capability ${JSON.stringify(cap)} is carried by no test title`);
            }
          }
        }
      }
    }
    if (rowCaps && typeof rowCaps === 'object') {
      for (const cap of Object.keys(rowCaps)) {
        if (!capabilities.includes(cap)) {
          findings.push(`the ${JSON.stringify(rowName)} row states capability ${JSON.stringify(cap)}, which is not in the capability list`);
        }
      }
    }
  }
  return findings;
}

const TEST_TITLE = /\/\/[^\n]*|(?:^|[^\w$.'"`])test\s*\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/g;

/**
 * Extracts string literal titles passed as the first argument to `test(...)` in a JS/MJS source file,
 * ignoring `//` line comments and matches preceded by quotes or member access.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function testTitlesIn(source) {
  const titles = [];
  for (const [, single, double, template] of source.matchAll(TEST_TITLE)) {
    const raw = single ?? double ?? template;
    if (raw !== undefined) titles.push(raw.replace(/\\(.)/g, '$1'));
  }
  return titles;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CAPABILITIES_HEADING = '## Capabilities';

function capabilityTableFindings(markdown, rows) {
  if (!Object.values(rows).some((row) => row?.capabilities !== undefined)) return [];
  const parsed = capabilityTable(markdown);
  if (parsed === undefined) return ['there is no Capabilities table'];
  const findings = [];
  const { columns, cells } = parsed;
  for (const rowName of Object.keys(rows)) {
    if (!columns.includes(rowName)) findings.push(`the capabilities table has no column for the ${JSON.stringify(rowName)} row`);
  }
  for (const column of columns) {
    if (!Object.hasOwn(rows, column)) findings.push(`the capabilities table has a column for the ${JSON.stringify(column)} row, which the harness table does not hold`);
  }
  for (const [rowName, row] of Object.entries(rows)) {
    if (!columns.includes(rowName)) continue;
    const rowCaps = row.capabilities ?? {};
    for (const [cap, entry] of Object.entries(rowCaps)) {
      const expected = entry.offered === false ? 'not offered' : entry.kind;
      const said = cells.get(cap)?.get(rowName);
      if (said === undefined) {
        findings.push(`the capabilities table does not state ${JSON.stringify(cap)} for the ${JSON.stringify(rowName)} row`);
      } else if (said !== expected) {
        findings.push(`the capabilities table says ${JSON.stringify(cap)} for the ${JSON.stringify(rowName)} row is ${JSON.stringify(said)}, but its row says ${JSON.stringify(expected)}`);
      }
    }
    for (const [cap, rowValues] of cells) {
      if (rowValues.has(rowName) && !Object.hasOwn(rowCaps, cap)) {
        findings.push(`the capabilities table states ${JSON.stringify(cap)} for the ${JSON.stringify(rowName)} row, which its row does not hold`);
      }
    }
  }
  return findings;
}

/** Parses the `## Capabilities` Markdown table into its harness column names and capability->row->token map. */
function capabilityTable(markdown) {
  const after = markdown.split(CAPABILITIES_HEADING)[1];
  if (after === undefined) return undefined;
  const section = after.split('\n## ')[0];
  const tableLines = section.split('\n').filter((line) => line.startsWith('|'));
  if (tableLines.length < 2) return undefined;
  const splitRow = (line) => line.split('|').slice(1, -1).map((cell) => cell.trim());
  const header = splitRow(tableLines[0]);
  const headerSlots = header.slice(1).map((cell) => cell.match(/`([^`]+)`/)?.[1]);
  const columns = headerSlots.filter((name) => name !== undefined);
  const cells = new Map();
  for (const line of tableLines.slice(2)) {
    const parts = splitRow(line);
    const cap = parts[0]?.match(/^`([^`]+)`/)?.[1];
    if (cap === undefined) continue;
    const rowValues = new Map();
    for (let i = 0; i < headerSlots.length; i += 1) {
      const column = headerSlots[i];
      if (column === undefined) continue;
      const token = parts[i + 1]?.match(/^`([^`]+)`/)?.[1];
      if (token !== undefined) rowValues.set(column, token);
    }
    cells.set(cap, rowValues);
  }
  return { columns, cells };
}

const REQUIREMENTS_HEADING = '## What a new harness must offer';

/** The row fields the requirements' table names: each name in backticks in its rows' last cell. */
function requiredFields(markdown) {
  const after = markdown.split(REQUIREMENTS_HEADING)[1] ?? '';
  const section = after.split('\n## ')[0];
  const lastCells = section.split('\n').filter((line) => line.startsWith('|')).map((line) => line.split('|').at(-2) ?? '');
  return new Set(lastCells.flatMap((cell) => [...cell.matchAll(/`([^`]+)`/g)].map(([, field]) => field)));
}

function rowFieldFindings(named, held) {
  return [
    ...[...named].filter((field) => !held.has(field)).map((field) => `the requirements of a new harness name the row field ${JSON.stringify(field)}, which no row holds`),
    ...[...held].filter((field) => !named.has(field)).map((field) => `the requirements of a new harness do not name the row field ${JSON.stringify(field)}`),
  ];
}

const TURN_EVENT_LINE = /^\|\s*`([^`]+)`\s*\|\s*(turn-started|in-turn|turn-ended)\b/;

/** Each harness section's turn events, by the row its heading names: each event's meaning, as its table says. */
function harnessSections(markdown) {
  const sections = new Map();
  let said;
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) {
      const row = line.match(/`([^`]+)`/)?.[1];
      said = row === undefined ? undefined : new Map();
      if (row !== undefined) sections.set(row, said);
    } else {
      const [, event, meaning] = line.match(TURN_EVENT_LINE) ?? [];
      if (said !== undefined && event !== undefined) said.set(event, meaning);
    }
  }
  return sections;
}

function turnEventFindings(row, events, said) {
  const section = `the section for the ${JSON.stringify(row)} row`;
  return [
    ...Object.entries(events).filter(([event, meaning]) => said.get(event) !== meaning).map(([event, meaning]) => `${section} does not say that its ${event} means ${meaning}`),
    ...[...said].filter(([event, meaning]) => events[event] !== meaning).map(([event, meaning]) => `${section} says that its ${event} means ${meaning}, which its row does not map`),
  ];
}
