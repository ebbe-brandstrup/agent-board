import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf, writeInBoard } from '../src/local/board-folders.mjs';
import { forwarderRecord, serialiseForwarderRecord } from '../src/forwarder/liveness.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { openRecordForWriting, RecordUnavailable } from '../src/local/record-store.mjs';
import { postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { virtualClock } from './clock.mjs';
import { scratchFolders } from './scratch.mjs';

const newScratch = scratchFolders('board-forwarder-lease-');
const LEASE_MS = 1000;
const IDLE_MS = 500;
const WATCH_MS = 20;
const builder = MemberId.parse('run/builder');
const critic = MemberId.parse('run/critic');

/** A board folder whose grants let the builder address the critic, and the timing a case runs it on. */
async function boardOf() {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }), () => 0);
  const clock = virtualClock();
  return { root, folder, clock, timing: timingOf({ forwarder: LEASE_MS }, clock) };
}

/** The builder's post to the critic, as the outbox file name and text a command writes. */
function aPost() {
  const name = requestFileName({ message: BoardId.fresh(systemClock) });
  return { name, text: serialiseRequest(postRequest({ to: critic, text: 'to the critic' })) };
}

async function writePost(folder) {
  const post = aPost();
  await writeIntoOutbox(await ownFoldersOf(folder, builder), post, { now: () => 0 });
  return post;
}

/** The expiries the forwarder's records hold, noted each time the clock sleeps. */
function noteExpiriesOnSleep(clock, forwarders) {
  const untils = new Set();
  const sleep = clock.sleep;
  clock.sleep = async (...args) => {
    await sleep(...args);
    for (const name of readdirSync(forwarders).filter((each) => each.endsWith('.json'))) untils.add(JSON.parse(readFileSync(path.join(forwarders, name), 'utf8')).until);
  };
  return untils;
}

test("a forwarder waiting to open the record another connection holds keeps its record renewed", async () => {
  const { root, folder, clock, timing } = await boardOf();
  const untils = noteExpiriesOnSleep(clock, folder.forwarders);
  let held = 30;
  const openRecord = (file, options) => {
    if (held-- > 0) throw new RecordUnavailable(new Error('held by another connection'));
    return openRecordForWriting(file, options);
  };
  await runForwarder(root, { emit: () => {}, timing, openRecord });
  assert.ok(untils.size >= 3, `${untils.size} distinct expiries seen while it waited`);
});

test("a forwarder whose decision waits for the record another connection holds keeps its record renewed, and then decides", async () => {
  const { root, folder, clock, timing } = await boardOf();
  await writePost(folder);
  const untils = noteExpiriesOnSleep(clock, folder.forwarders);
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      decideAll: async (chooses) => {
        for (let wait = 0; wait < 30; wait += 1) await options.clock.sleep(WATCH_MS);
        return record.decideAll(chooses);
      },
    };
  };
  const ended = await runForwarder(root, { emit: () => {}, timing, openRecord });
  assert.equal(ended.pass.recorded, 1);
  assert.ok(untils.size >= 3, `${untils.size} distinct expiries seen while it waited`);
});

test("a forwarder that finds another forwarder's record live at a renewal ends with its own record let go, and the other's left", async () => {
  const { root, folder, clock, timing } = await boardOf();
  const successor = serialiseForwarderRecord(forwarderRecord('successor', clock.now(), 10 * LEASE_MS));
  const openRecord = (file, options) => {
    writeFileSync(path.join(folder.forwarders, 'successor.json'), successor);
    return openRecordForWriting(file, options);
  };
  await assert.rejects(runForwarder(root, { watch: WATCH_MS, emit: () => {}, timing, openRecord }), (error) => error.code === 'forwarder-running');
  assert.deepEqual(readdirSync(folder.forwarders).filter((name) => name.endsWith('.json')), ['successor.json']);
});

test('a forwarder run with an idle length ends once it has taken no request for that long, its record let go', async () => {
  const { root, folder, timing } = await boardOf();
  const lines = [];
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: (line) => lines.push(line), timing });
  assert.deepEqual([ended, lines], [{ stopped: root }, [{ forwarding: root }]]);
  assert.deepEqual(readdirSync(folder.forwarders).filter((name) => name.endsWith('.json')), []);
});

test('a forwarder whose record is held by another connection is not idle, however long it waits', async () => {
  const { root, folder, timing } = await boardOf();
  await writePost(folder);
  const stopping = new AbortController();
  let reads = 0;
  let readsWithoutItsRecord = 0;
  const held = () => {
    reads += 1;
    if (!readdirSync(folder.forwarders).some((name) => name.endsWith('.json'))) readsWithoutItsRecord += 1;
    if (reads === 200) stopping.abort();
    throw new RecordUnavailable(new Error('held by another connection'));
  };
  const openRecord = () => ({ available: held, close: () => {} });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord, signal: stopping.signal });
  assert.deepEqual([ended, reads, readsWithoutItsRecord], [{ stopped: root }, 200, 0], 'it never let its record go for being idle');
});

/**
 * An `openRecord` whose record is the real one, and that, at the first look into the outboxes after
 * the forwarder's record was let go, does what `atTheLook` says: writes a request as a member's
 * command would, or another forwarder's record. The outbox of the builder exists by then.
 */
function openRecordWhere(folder, atTheLook) {
  return (file, options) => {
    const record = openRecordForWriting(file, options);
    let looked = false;
    return {
      ...record,
      available: () => {
        record.available();
        const released = readdirSync(folder.forwarders).every((name) => !name.endsWith('.json'));
        if (!released || looked) return;
        looked = true;
        atTheLook();
      },
    };
  };
}

function writeRequestSynchronously(folder) {
  const post = aPost();
  writeFileSync(path.join(folder.outbox(builder), post.name), post.text);
}

test('a forwarder ending idle that finds a request in its last look takes its record again and decides it', async () => {
  const { root, folder, timing } = await boardOf();
  await writePost(folder);
  const stopping = new AbortController();
  const lines = [];
  const emit = (line) => {
    lines.push(line);
    if (lines.filter(({ pass }) => pass?.recorded === 1).length === 2) stopping.abort();
  };
  const openRecord = openRecordWhere(folder, () => writeRequestSynchronously(folder));
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit, timing, openRecord, signal: stopping.signal });
  const recorded = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };
  assert.deepEqual([ended, lines], [{ stopped: root }, [{ forwarding: root }, recorded, recorded]]);
});

test("a forwarder ending idle that finds a request in its last look where another forwarder's record is live ends, leaving the request to that forwarder", async () => {
  const { root, folder, clock, timing } = await boardOf();
  await writePost(folder);
  const lines = [];
  const other = serialiseForwarderRecord(forwarderRecord('other', clock.now(), 1000 * LEASE_MS));
  const openRecord = openRecordWhere(folder, () => {
    writeRequestSynchronously(folder);
    writeFileSync(path.join(folder.forwarders, 'other.json'), other);
  });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: (line) => lines.push(line), timing, openRecord });
  assert.deepEqual([ended, lines.length, readdirSync(folder.forwarders).filter((name) => name.endsWith('.json'))], [{ stopped: root }, 2, ['other.json']]);
});
