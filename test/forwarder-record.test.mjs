import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  forwarderRecord, hasLiveForwarder, readForwarderRecords, releaseForwarderRecord, renewForwarderRecord, takeForwarderRecord,
} from '../src/local/forwarder-record.mjs';
import { leaseUntil } from '../src/lease.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { scratchFolders } from './scratch.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const NOW = msOfTime('2026-11-27T10:00:00.000Z');
const LEASE_MS = 2000;
const newScratch = scratchFolders('board-forwarders-');
const newFolder = async () => path.join(await newScratch(), 'forwarders');
const liveAt = async (folder, now) => hasLiveForwarder(await readForwarderRecords(folder), now);

test("a forwarder's renewal written from a time already past leaves another forwarder's live record live", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, forwarderRecord('running', NOW, LEASE_MS), NOW);
  await renewForwarderRecord(folder, forwarderRecord('resumed', NOW - 10_000, LEASE_MS), () => NOW);
  assert.equal(await liveAt(folder, NOW + 1000), true);
});

test('a renewal takes its time when it writes', async () => {
  const folder = await newFolder();
  await renewForwarderRecord(folder, forwarderRecord('running', NOW, LEASE_MS), () => NOW);
  await renewForwarderRecord(folder, forwarderRecord('running', NOW + 5000, LEASE_MS), () => NOW + 5000);
  assert.deepEqual((await readForwarderRecords(folder)).map(({ until }) => until), [leaseUntil(NOW + 5000, LEASE_MS)]);
});

test("a forwarder starts only while no other's record is live, and removes the expired ones it finds", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, forwarderRecord('first', NOW, LEASE_MS), NOW);
  await assert.rejects(takeForwarderRecord(folder, forwarderRecord('second', NOW + 1000, LEASE_MS), NOW + 1000), (error) => error instanceof BoardRefusal && error.code === 'forwarder-running');
  await takeForwarderRecord(folder, forwarderRecord('second', NOW + 3000, LEASE_MS), NOW + 3000);
  assert.deepEqual((await readForwarderRecords(folder)).map(({ holder }) => holder), ['second']);
});

test("a forwarder that stops removes its own record and no other's", async () => {
  const folder = await newFolder();
  await renewForwarderRecord(folder, forwarderRecord('one', NOW, LEASE_MS), () => NOW);
  await renewForwarderRecord(folder, forwarderRecord('two', NOW, LEASE_MS), () => NOW);
  await releaseForwarderRecord(folder, 'one');
  assert.deepEqual((await readForwarderRecords(folder)).map(({ holder }) => holder), ['two']);
  assert.equal((await readdir(folder)).filter((name) => name.endsWith('.json')).length, 1);
});

test('a board with no forwarder records has no live forwarder', async () => {
  assert.equal(await liveAt(await newFolder(), NOW), false);
});
