import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { writeInBoard } from '../src/local/files.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './clock.mjs';
import { scratchFolders } from './scratch.mjs';

const newScratch = scratchFolders('board-forwarding-');
const LEASE_MS = 1000;
const TICK_MS = 100;
const MEMBERS = 12;

/** A clock that moves on by `TICK_MS` each time it is read, and notes the forwarder's record at each reading. */
function tickingClock(forwarders) {
  const base = virtualClock();
  let time = base.now();
  const untils = new Set();
  const noteRecords = () => {
    for (const name of readdirSync(forwarders).filter((each) => each.endsWith('.json'))) {
      untils.add(JSON.parse(readFileSync(path.join(forwarders, name), 'utf8')).until);
    }
  };
  return {
    clock: { ...base, now: () => { time += TICK_MS; noteRecords(); return time; } },
    untils,
  };
}

test("a local pass over many members' outboxes renews the forwarder's record at each member it takes, not only when it ends", async () => {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  const members = Object.fromEntries(Array.from({ length: MEMBERS }, (_, index) => [`run/member-${index}`, {}]));
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members }), () => 0);
  const { clock, untils } = tickingClock(folder.forwarders);
  const timing = timingOf({ forwarder: LEASE_MS }, clock);
  await runForwarder(root, { emit: () => {}, timing });
  assert.ok(untils.size >= 4, `${untils.size} distinct expiries seen`);
});
