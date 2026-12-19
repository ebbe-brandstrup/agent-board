import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  forwarderRecord, hasLiveForwarder, readForwarderRecords, releaseForwarderRecord, renewForwarderRecord, serialiseForwarderRecord, takeForwarderRecord,
} from '../src/local/forwarder-record.mjs';
import { underClaimLock } from '../src/local/claim-lock.mjs';
import { leaseUntil } from '../src/lease.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';
import { makeBoardFolder } from '../src/local/board-folders.mjs';
import { startWatched } from './support/places/run-board.mjs';

const NOW = msOfTime('2026-11-27T10:00:00.000Z');
const LEASE_MS = 2000;
const newScratch = scratchFolders('board-forwarders-');
/** A forwarders folder not made yet, in a board folder of its own. */
const unmadeFolder = async () => path.join(await newScratch(), 'forwarders');
/** A board's forwarders folder, made as a board makes it. */
const newFolder = async () => {
  const folder = await unmadeFolder();
  await makeBoardFolder(path.dirname(folder), folder);
  return folder;
};
const liveAt = async (folder, now) => hasLiveForwarder(await readForwarderRecords(folder), now);
/** A forwarder's lease for `holder`, as its run asks the record to write it. */
const leaseOf = (holder) => ({ holder, length: LEASE_MS });
/** A clock at `time`, which a case moves. */
const clockAt = (time) => virtualClock(time);
const refusedAsRunning = (error) => error instanceof BoardRefusal && error.code === 'forwarder-running';
const holdersIn = async (folder) => (await readForwarderRecords(folder)).map(({ holder }) => holder).sort();

/** A stop signal that aborts once `clock` has been slept three times, so a wait on it is stopped while it waits. */
function abortedAfterThreeSleeps(clock) {
  const stopping = new AbortController();
  const sleep = clock.sleep;
  clock.sleep = async (ms, options) => {
    if (clock.slept.length === 3) stopping.abort();
    return sleep(ms, options);
  };
  return stopping;
}

test("a renewal that finds another forwarder's record live is refused, writes nothing, and leaves that record live", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, leaseOf('running'), { clock: clockAt(NOW) });
  await assert.rejects(renewForwarderRecord(folder, leaseOf('resumed'), { clock: clockAt(NOW + 1000) }), refusedAsRunning);
  assert.deepEqual(await holdersIn(folder), ['running']);
  assert.equal(await liveAt(folder, NOW + 1000), true);
});

test('a renewal takes its time when it writes', async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, leaseOf('running'), { clock: clockAt(NOW) });
  await renewForwarderRecord(folder, leaseOf('running'), { clock: clockAt(NOW + 5000) });
  assert.deepEqual((await readForwarderRecords(folder)).map(({ until }) => until), [leaseUntil(NOW + 5000, LEASE_MS)]);
});

test("a renewal where the other forwarder's record has lapsed is written, and removes the lapsed one", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, leaseOf('second'), { clock: clockAt(NOW) });
  writeFileSync(path.join(folder, 'first.json'), serialiseForwarderRecord(forwarderRecord('first', NOW, LEASE_MS)));
  await renewForwarderRecord(folder, leaseOf('second'), { clock: clockAt(NOW + 3000) });
  assert.deepEqual(await holdersIn(folder), ['second']);
});

for (const { gone, folderOf } of [
  { gone: 'the forwarders folder', folderOf: unmadeFolder },
  { gone: 'its own record', folderOf: newFolder },
]) {
  test(`a renewal where ${gone} is not there is refused no-board and makes nothing`, async () => {
    const folder = await folderOf();
    const before = await readdir(path.dirname(folder));
    await assert.rejects(renewForwarderRecord(folder, leaseOf('running'), { clock: clockAt(NOW) }), (error) => error instanceof BoardRefusal && error.code === 'no-board');
    assert.deepEqual([await readdir(path.dirname(folder)), await holdersIn(folder)], [before, []]);
  });
}

test("a forwarder starts only while no other's record is live, and removes the expired ones it finds", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, leaseOf('first'), { clock: clockAt(NOW) });
  await assert.rejects(takeForwarderRecord(folder, leaseOf('second'), { clock: clockAt(NOW + 1000) }), refusedAsRunning);
  await takeForwarderRecord(folder, leaseOf('second'), { clock: clockAt(NOW + 3000) });
  assert.deepEqual(await holdersIn(folder), ['second']);
});

test("a forwarder that stops removes its own record and no other's", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, leaseOf('one'), { clock: clockAt(NOW) });
  writeFileSync(path.join(folder, 'two.json'), serialiseForwarderRecord(forwarderRecord('two', NOW, LEASE_MS)));
  await releaseForwarderRecord(folder, 'one');
  assert.deepEqual(await holdersIn(folder), ['two']);
  assert.equal((await readdir(folder)).filter((name) => name.endsWith('.json')).length, 1);
});

test('a forwarders folder made fresh and empty is read as holding no records, so as no live forwarder', async () => {
  const folder = await newFolder();
  assert.deepEqual(await readForwarderRecords(folder), []);
  assert.equal(await liveAt(folder, NOW), false);
});

test('eight claims made at once in one process leave one holder, the others refused', async () => {
  const folder = await newFolder();
  const holders = Array.from({ length: 8 }, (_, index) => `holder-${index}`);
  const outcomes = await Promise.allSettled(holders.map((holder) => takeForwarderRecord(folder, leaseOf(holder), { clock: clockAt(NOW) })));
  assert.deepEqual(outcomes.filter(({ status }) => status === 'rejected').map(({ reason }) => refusedAsRunning(reason)), Array(7).fill(true));
  assert.equal((await holdersIn(folder)).length, 1);
});

test('a claim waits on its clock while another holds the claim lock, and writes once it is let go', async (t) => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, leaseOf('seed'), { clock: clockAt(NOW) });
  let letGo;
  const held = new Promise((resolve) => { letGo = resolve; });
  const locked = new Promise((resolve) => {
    underClaimLock(folder, { clock: clockAt(NOW) }, () => { resolve(); return held; });
  });
  await locked;
  const clock = clockAt(NOW + 1000);
  const renewing = renewForwarderRecord(folder, leaseOf('seed'), { clock });
  const first = await Promise.race([renewing.then(() => 'wrote'), eventually(t.signal, () => clock.slept.length, (slept) => slept >= 3, 'the claim waits on its clock').then(() => 'waited')]);
  assert.equal(first, 'waited');
  assert.deepEqual((await readForwarderRecords(folder)).map(({ until }) => until), [leaseUntil(NOW, LEASE_MS)]);
  letGo();
  await renewing;
  assert.deepEqual((await readForwarderRecords(folder)).map(({ until }) => until), [leaseUntil(clock.now(), LEASE_MS)]);
});

test('a take waiting while another holds the claim lock ends with the abort of its signal, and writes nothing', async (t) => {
  const folder = await newFolder();
  let letGo;
  const held = new Promise((resolve) => { letGo = resolve; });
  const locked = new Promise((resolve) => {
    underClaimLock(folder, { clock: clockAt(NOW) }, () => { resolve(); return held; });
  });
  await locked;
  t.after(() => letGo());
  const clock = boundedClock(1000, NOW);
  const stopping = abortedAfterThreeSleeps(clock);
  await assert.rejects(takeForwarderRecord(folder, leaseOf('stopped'), { clock, signal: stopping.signal }), (error) => error?.name === 'AbortError');
  assert.deepEqual([clock.slept.length, await holdersIn(folder)], [3, []]);
});

/** A process that claims `folder` as the forwarder `killed` at time `NOW`, then holds the claim lock and says so. */
function holdingTheLock(folder) {
  const script = `
    const { takeForwarderRecord } = await import(${JSON.stringify(new URL('../src/local/forwarder-record.mjs', import.meta.url).href)});
    const { underClaimLock } = await import(${JSON.stringify(new URL('../src/local/claim-lock.mjs', import.meta.url).href)});
    const clock = { now: () => ${NOW}, sleep: async () => {} };
    await takeForwarderRecord(${JSON.stringify(folder)}, { holder: 'killed', length: ${LEASE_MS} }, { clock });
    await underClaimLock(${JSON.stringify(folder)}, { clock }, () => {
      process.stdout.write('held\\n');
      return new Promise(() => {});
    });
  `;
  return startWatched(process.execPath, ['--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
}

test('a forwarder killed while it holds the claim lock does not stop the next claim once its record lapses', async (t) => {
  const folder = await newFolder();
  const holder = await holdingTheLock(folder);
  await settles(t.signal, once(holder.child.stdout, 'data'), 'the forwarder holds the claim lock');
  holder.kill('SIGKILL');
  await settles(t.signal, holder.exited, 'the killed forwarder ends');
  await assert.rejects(takeForwarderRecord(folder, leaseOf('next'), { clock: clockAt(NOW + 1000) }), refusedAsRunning);
  await takeForwarderRecord(folder, leaseOf('next'), { clock: clockAt(NOW + 3000) });
  assert.deepEqual(await holdersIn(folder), ['next']);
  await holder.stop();
});
