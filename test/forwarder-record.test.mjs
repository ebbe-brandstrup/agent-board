import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  forwarderRecord, hasLiveForwarder, keepForwarderRecord, readForwarderRecords, releaseForwarderRecord, renewForwarderRecord, takeForwarderRecord,
} from '../src/local/forwarder-record.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { BoardRefusal } from '../src/refusal.mjs';

const NOW = Date.parse('2026-11-27T10:00:00.000Z');
const newFolder = async () => path.join(await mkdtemp(path.join(tmpdir(), 'board-forwarders-')), 'forwarders');
const liveAt = async (folder, now) => hasLiveForwarder(await readForwarderRecords(folder), now);

test("a forwarder's renewal written from a time already past leaves another forwarder's live record live", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, forwarderRecord('running', NOW, 20), NOW);
  await renewForwarderRecord(folder, 'resumed', 20, () => NOW - 10_000);
  assert.equal(await liveAt(folder, NOW + 1000), true);
});

test('a renewal takes its time when it writes', async () => {
  const folder = await newFolder();
  let now = NOW;
  await renewForwarderRecord(folder, 'running', 20, () => now);
  now += 5000;
  await renewForwarderRecord(folder, 'running', 20, () => now);
  assert.deepEqual((await readForwarderRecords(folder)).map(({ until }) => until), [new Date(NOW + 7000).toISOString()]);
});

test("a forwarder starts only while no other's record is live, and removes the expired ones it finds", async () => {
  const folder = await newFolder();
  await takeForwarderRecord(folder, forwarderRecord('first', NOW, 20), NOW);
  await assert.rejects(takeForwarderRecord(folder, forwarderRecord('second', NOW + 1000, 20), NOW + 1000), (error) => error instanceof BoardRefusal && error.code === 'forwarder-running');
  await takeForwarderRecord(folder, forwarderRecord('second', NOW + 3000, 20), NOW + 3000);
  assert.deepEqual((await readForwarderRecords(folder)).map(({ holder }) => holder), ['second']);
});

test("a forwarder that stops removes its own record and no other's", async () => {
  const folder = await newFolder();
  await renewForwarderRecord(folder, 'one', 20, () => NOW);
  await renewForwarderRecord(folder, 'two', 20, () => NOW);
  await releaseForwarderRecord(folder, 'one');
  assert.deepEqual((await readForwarderRecords(folder)).map(({ holder }) => holder), ['two']);
  assert.equal((await readdir(folder)).filter((name) => name.endsWith('.json')).length, 1);
});

test('a board with no forwarder records has no live forwarder', async () => {
  assert.equal(await liveAt(await newFolder(), NOW), false);
});

test('a kept record is renewed on a timer of its own until the keeping stops', async () => {
  const folder = await newFolder();
  const started = Date.now();
  await takeForwarderRecord(folder, forwarderRecord('running', started, 20), started);
  const until = async () => Date.parse((await readForwarderRecords(folder))[0].until);
  const keeping = keepForwarderRecord(folder, 'running', 20, Date.now);
  let renewed;
  try {
    await sleep(1200);
    renewed = await until();
    assert.ok(renewed >= started + 2000 + 1000, `renewed until ${new Date(renewed).toISOString()}`);
  } finally {
    await keeping.stop();
  }
  await sleep(700);
  assert.equal(await until(), renewed);
});
