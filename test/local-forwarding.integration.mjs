import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf, writeInBoard } from '../src/local/board-folders.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { timingOf } from '../src/timing.mjs';
import { RecordUnavailable } from '../src/local/record-store.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { systemClock } from '../src/system-clock.mjs';

const newScratch = scratchFolders('board-forwarding-');
const LEASE_MS = 1000;
const TICK_MS = 100;
const MEMBERS = 12;

/** A clock that moves on by `TICK_MS` each time it is read, and notes the forwarder's record at each reading. */
function tickingClock(forwarders, tick = TICK_MS) {
  const base = virtualClock();
  let time = base.now();
  const untils = new Set();
  const noteRecords = () => {
    for (const name of readdirSync(forwarders).filter((each) => each.endsWith('.json'))) {
      untils.add(JSON.parse(readFileSync(path.join(forwarders, name), 'utf8')).until);
    }
  };
  return {
    clock: { ...base, now: () => { time += tick; noteRecords(); return time; } },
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

test("a pass whose reads of the record are met by a record another connection holds keeps the forwarder's record renewed: waiting on a reader is not a hang", async () => {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  const builder = MemberId.parse('run/builder');
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }), () => 0);
  const asked = { message: BoardId.fresh(systemClock) };
  await writeIntoOutbox(await ownFoldersOf(folder, builder), { name: requestFileName(asked), text: serialiseRequest(postRequest({ to: MemberId.parse('run/critic'), text: 'held back' })) }, { now: () => 0 });
  const { clock, untils } = tickingClock(folder.forwarders, 300);
  const timing = timingOf({ forwarder: LEASE_MS }, clock);
  const held = () => { throw new RecordUnavailable(new Error('held by another connection')); };
  const openRecord = () => ({ available: () => {}, refusal: held, addressed: held, facts: held, post: held, close: () => {} });
  const ended = await runForwarder(root, { emit: () => {}, timing, openRecord });
  assert.equal(ended.pass.recorded, 0);
  assert.ok(untils.size >= 2, `${untils.size} distinct expiries seen: the held pass renewed nothing`);
});
