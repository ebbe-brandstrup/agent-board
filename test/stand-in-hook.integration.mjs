import { eventually, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { processesFileOf, standIn } from './support/places/harness/hook.mjs';
import { killIfStill } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { processIdentity } from '../src/harness-process.mjs';

const newFolder = scratchFolders('stand-in-hook-');
/** A hook command whose process runs until it is killed, so its id stays its own while the case reads it. */
const UNTIL_KILLED = 'exec tail -f /dev/null';
const linesOf = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

test("a stand-in's hook records the process it starts with that process's start, so a case's cleanup can tell it from a later holder of its id", async ({ signal }) => {
  const events = path.join(await newFolder(), 'events.jsonl');
  const { child, ended } = standIn(events).hook(UNTIL_KILLED, '');
  const [started] = await eventually(signal, () => linesOf(processesFileOf(events)), (lines) => lines.length > 0, 'the hook records the process it started');
  try {
    assert.deepEqual(started, { pid: child.pid, startedAt: (await processIdentity(child.pid)).startedAt });
  } finally {
    await killIfStill(started);
  }
  await ended;
});

test("a stand-in's hook records the start of what it runs before anything the stand-in records after starting it", async () => {
  const events = path.join(await newFolder(), 'events.jsonl');
  const { record, hook } = standIn(events);
  const { child, ended } = hook('true', '');
  record({ event: 'Stop' });
  assert.deepEqual(await linesOf(events), [{ event: 'receiver-started', pid: child.pid }, { event: 'Stop' }]);
  await ended;
});
