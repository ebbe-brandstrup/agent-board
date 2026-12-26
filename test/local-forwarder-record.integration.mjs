import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { isLive, readForwarderLease, takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { leaseUntil } from '../src/lease.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { makeBoard } from '../src/local/board-folders.mjs';

const NOW = msOfTime('2026-11-27T10:00:00.000Z');
const LEASE_MS = 2000;
const newScratch = scratchFolders('board-forwarders-');
/** A board's folder, made as a forwarder makes it before it claims the lease. */
const newBoard = async () => {
  const folder = boardFolder(path.join(await newScratch(), 'board'));
  await makeBoard(folder.root);
  return folder;
};
/** A forwarder's lease for `holder`, as its run asks the lease to be written. */
const leaseOf = (holder) => ({ holder, length: LEASE_MS, pid: '7' });
const claimAt = (folder, holder, time) => takeForwarderLease(folder, leaseOf(holder), { clock: virtualClock(time) });
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const holderAt = async (folder, time) => {
  const lease = await readForwarderLease(folder);
  return isLive(lease, time) ? lease.holder : undefined;
};

test('a board whose lease was never claimed has no lease, so no live forwarder', async () => {
  assert.equal(await readForwarderLease(await newBoard()), undefined);
});

test("a claim while another forwarder's lease is live is refused forwarder-running, and the live lease is left as it was", async () => {
  const folder = await newBoard();
  await claimAt(folder, 'first', NOW);
  const before = await readForwarderLease(folder);
  await assert.rejects(claimAt(folder, 'second', NOW + 1000), refusedAs('forwarder-running'));
  assert.deepEqual(await readForwarderLease(folder), before);
});

test('a claim on a lapsed lease lands, and the holder it replaced finds its next renewal refused forwarder-running, writing nothing', async () => {
  const folder = await newBoard();
  const first = await claimAt(folder, 'first', NOW);
  await claimAt(folder, 'second', NOW + LEASE_MS);
  await assert.rejects(first.renew(), refusedAs('forwarder-running'));
  assert.equal(await holderAt(folder, NOW + LEASE_MS), 'second');
});

test("a renewal stamps the lease's expiry at the time of the renewal", async () => {
  const folder = await newBoard();
  const clock = virtualClock(NOW);
  const held = await takeForwarderLease(folder, leaseOf('running'), { clock });
  await clock.sleep(5000);
  await held.renew();
  assert.equal((await readForwarderLease(folder)).until, leaseUntil(NOW + 5000, LEASE_MS));
});

for (const [gone, removed] of [['the forwarders folder', (folder) => folder.forwarders], ["the lease's place", (folder) => folder.forwarderLease]]) {
  test(`a renewal where ${gone} is not there is refused no-board and makes nothing`, async () => {
    const folder = await newBoard();
    const held = await claimAt(folder, 'running', NOW);
    await rm(removed(folder), { recursive: true });
    const before = await readdir(folder.root);
    await assert.rejects(held.renew(), refusedAs('no-board'));
    assert.deepEqual(await readdir(folder.root), before);
  });
}

test('a release lapses the lease at once, so the next claim lands', async () => {
  const folder = await newBoard();
  await (await claimAt(folder, 'one', NOW)).release();
  assert.equal(await holderAt(folder, NOW), undefined);
  await claimAt(folder, 'two', NOW);
  assert.equal(await holderAt(folder, NOW), 'two');
});

test("a release by a holder whose lease another claimed since leaves the other's lease live", async () => {
  const folder = await newBoard();
  const first = await claimAt(folder, 'first', NOW);
  await claimAt(folder, 'second', NOW + LEASE_MS);
  await first.release();
  assert.equal(await holderAt(folder, NOW + LEASE_MS), 'second');
});

test('eight claims made at once in one process leave one holder, the others refused', async () => {
  const folder = await newBoard();
  const holders = Array.from({ length: 8 }, (_, index) => `holder-${index}`);
  const outcomes = await Promise.allSettled(holders.map((holder) => claimAt(folder, holder, NOW)));
  assert.deepEqual(outcomes.filter(({ status }) => status === 'rejected').map(({ reason }) => refusedAs('forwarder-running')(reason)), Array(7).fill(true));
  const [won] = outcomes.map((outcome, index) => [outcome, holders[index]]).filter(([{ status }]) => status === 'fulfilled').map(([, holder]) => holder);
  assert.equal(await holderAt(folder, NOW), won);
});
