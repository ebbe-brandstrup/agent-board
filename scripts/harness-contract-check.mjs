/**
 * The harness contract, `HARNESSES.md`, names each harness row in a section of its own, a `##`
 * heading that names the row in backticks, and says in that section's event table what each of the
 * harness's events means. An event whose meaning cell begins with a turn meaning (`turn-started`,
 * `in-turn`, `turn-ended`) is a turn event; any other event in the table, such as one that arms the
 * receiver, is not judged. Its "What a new harness must offer" table names, in its last column, every
 * field a row holds, and no other.
 *
 * @param {string} markdown the harness contract
 * @param {Record<string, { events: Record<string, string> }>} rows the harness table, each row's map
 *   of its harness's event names to their meanings
 * @returns {string[]} a finding for each row with no section, each section for a row the table does
 *   not hold, each event a row maps that its section does not give that meaning, each turn event
 *   a section gives a meaning its row does not map it to, and each row field the requirements of a
 *   new harness name that no row holds or leave out
 */
export function harnessContractFindings(markdown, rows) {
  const sections = harnessSections(markdown);
  return [
    ...Object.keys(rows).filter((row) => !sections.has(row)).map((row) => `there is no section for the ${JSON.stringify(row)} row`),
    ...[...sections.keys()].filter((row) => !Object.hasOwn(rows, row)).map((row) => `there is a section for the ${JSON.stringify(row)} row, which the harness table does not hold`),
    ...[...sections].filter(([row]) => Object.hasOwn(rows, row)).flatMap(([row, said]) => turnEventFindings(row, rows[row].events, said)),
    ...rowFieldFindings(requiredFields(markdown), new Set(Object.values(rows).flatMap(Object.keys))),
  ];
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
