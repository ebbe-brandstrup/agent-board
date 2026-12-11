import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { closeSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { keptWithinLimit, OUTPUT_LIMIT_VARIABLE } from '../src/local/forwarder-output.mjs';
import { scratchFolders } from './scratch.mjs';

const newScratch = scratchFolders('board-forwarder-output-');
const START = { forwarding: '/board' };
const FAULTS = { grants: { faults: [{ table: 'members.json', why: 'is not a table' }] } };
const PASS = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };

/** The writer a started forwarder prints through, into a file of its own, and what the file holds. */
async function outputTo(limit) {
  const file = path.join(await newScratch(), 'forwarder.log');
  const fd = openSync(file, 'a');
  const printed = [];
  const emit = keptWithinLimit((value) => printed.push(value), { [OUTPUT_LIMIT_VARIABLE]: limit }, { fd });
  return { emit, printed, held: () => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)), end: () => closeSync(fd) };
}

test('a forwarder run without the limit prints through the emit it was given', () => {
  const printed = [];
  const emit = keptWithinLimit((value) => printed.push(value), {});
  emit(PASS);
  assert.deepEqual(printed, [PASS]);
});

test("a started forwarder's file holds what it forwards and the faults of its grants, and no line for a pass", async () => {
  const output = await outputTo('4096');
  for (const value of [START, PASS, FAULTS, PASS]) output.emit(value);
  output.end();
  assert.deepEqual([output.held(), output.printed], [[START, FAULTS], []]);
});

test('a file a line would take past its limit is cut back to the first line, and the line is kept', async () => {
  const output = await outputTo(String(JSON.stringify(START).length + 1 + 3 * (JSON.stringify(FAULTS).length + 1)));
  const later = (index) => ({ grants: { faults: [{ table: `members-${index}.json`, why: 'is not a table' }] } });
  output.emit(START);
  for (let index = 0; index < 20; index += 1) output.emit(later(index));
  output.end();
  const held = output.held();
  assert.deepEqual([held[0], held.at(-1), held.length <= 4], [START, later(19), true]);
});
