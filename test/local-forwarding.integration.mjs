import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf } from '../src/local/board-folders.mjs';
import { writeInBoard } from './support/places/local/board-writes.mjs';
import { boardFolderInThisForm } from '../src/local/folder-opening.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { readOwnedRecord } from '../src/local/owned-record.mjs';
import { timingOf } from '../src/timing.mjs';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { facts } from '../src/local/shown-messages.mjs';

const newScratch = scratchFolders('board-forwarding-');
const LEASE_MS = 1000;
const TICK_MS = 100;
const MEMBERS = 12;
const UNDELIVERABLE_MS = 60_000;

/** A clock that moves on by `tick` each time it is read. */
function tickingClock(tick = TICK_MS) {
  const base = virtualClock();
  let time = base.now();
  return { ...base, now: () => { time += tick; return time; } };
}

/** How many times the forwarder's lease was renewed: each claim, renewal and release is one commit of it, and a run makes one claim and one release. */
const renewalsOf = async (folder) => (await readOwnedRecord(folder.forwarderLease)).version - 1;

test("a local pass over many members' outboxes renews the forwarder's record at each member it takes, not only when it ends", async () => {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  const members = Object.fromEntries(Array.from({ length: MEMBERS }, (_, index) => [`run/member-${index}`, {}]));
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members }), () => 0);
  const timing = timingOf({ forwarder: LEASE_MS }, tickingClock());
  await runForwarder(root, { emit: () => {}, timing });
  const renewals = await renewalsOf(folder);
  assert.ok(renewals >= 3, `${renewals} renewals made`);
});

test("a pass whose reads of the record are met by a record another connection holds keeps the forwarder's record renewed: waiting on a reader is not a hang", async () => {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  const builder = MemberId.parse('run/builder');
  await boardFolderInThisForm(root, () => 0);
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }), () => 0);
  const asked = { message: BoardId.fresh(systemClock) };
  await writeIntoOutbox(await ownFoldersOf(folder, builder), { name: requestFileName(asked), text: serialiseRequest(postRequest({ to: MemberId.parse('run/critic'), text: 'held back' })) }, { now: () => 0 });
  const timing = timingOf({ forwarder: LEASE_MS }, tickingClock(300));
  const held = () => { throw new RecordUnavailable(new Error('held by another connection')); };
  const openRecord = () => ({ available: () => {}, whileHeld: (work) => work(), refusal: held, addressed: held, facts: held, post: held, close: () => {} });
  const ended = await runForwarder(root, { emit: () => {}, timing, openRecord });
  assert.equal(ended.pass.recorded, 0);
  const renewals = await renewalsOf(folder);
  assert.ok(renewals >= 1, `${renewals} renewals made: the held pass renewed nothing`);
});

test("an undeliverable fact a pass writes is published by that pass, so a forwarder that ends after it leaves the fact readable", async () => {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
  await boardFolderInThisForm(root, () => 0);
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { [builder]: { address: [critic] }, [critic]: {} } }), () => 0);
  const asked = { message: BoardId.fresh(systemClock) };
  await writeIntoOutbox(await ownFoldersOf(folder, builder), { name: requestFileName(asked), text: serialiseRequest(postRequest({ to: critic, text: 'to a member with no session' })) }, { now: () => 0 });
  const clock = virtualClock();
  const timing = timingOf({ forwarder: LEASE_MS, undeliverable: UNDELIVERABLE_MS }, clock);
  await runForwarder(root, { emit: () => {}, timing });
  assert.deepEqual(Object.keys(await facts(folder, builder, asked.message)), ['delivered']);
  clock.advance(UNDELIVERABLE_MS);
  await runForwarder(root, { emit: () => {}, timing });
  assert.equal((await facts(folder, builder, asked.message)).undeliverable?.state, 'deaf');
});
