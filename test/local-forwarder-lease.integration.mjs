import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeBoardFolder, ownFoldersOf, writeInBoard } from '../src/local/board-folders.mjs';
import { underClaimLock } from '../src/local/claim-lock.mjs';
import { forwarderRecord, isLive, parseForwarderRecord, serialiseForwarderRecord } from '../src/forwarder/liveness.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { readViews } from '../src/local/view-reads.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { openRecordForWriting, RecordUnavailable } from '../src/local/record-store.mjs';
import { acknowledgeRequest, ASKS, parseRequestFileName, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-forwarder-lease-');
const LEASE_MS = 1000;
const IDLE_MS = 500;
const WATCH_MS = 20;
const builder = MemberId.parse('run/builder');
const critic = MemberId.parse('run/critic');

/** A board folder whose grants let the builder address the critic, and the timing a case runs it on, on `clock`. */
async function boardOf({ clock = virtualClock() } = {}) {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }), () => 0);
  return { root, folder, clock, timing: timingOf({ forwarder: LEASE_MS }, clock) };
}

const recordFilesIn = (folder) => readdirSync(folder.forwarders).filter((name) => name.endsWith('.json'));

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

/** Whether a forwarder's record in the board is live at the clock's time, as a starter judges it. */
function hasLiveRecordNow(folder, clock) {
  return recordFilesIn(folder).some((name) => isLive(parseForwarderRecord(readFileSync(path.join(folder.forwarders, name), 'utf8')), clock.now()));
}

test("a forwarder whose decision and publication each take most of its lease keeps its record live through its pass, so a starter does not take it for dead", async () => {
  const { root, folder, clock, timing } = await boardOf();
  await writePost(folder);
  let liveAtPublication;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      decideAll: async (chooses) => {
        clock.advance(0.6 * LEASE_MS);
        return record.decideAll(chooses);
      },
      publication: (...args) => {
        clock.advance(0.6 * LEASE_MS);
        liveAtPublication = hasLiveRecordNow(folder, clock);
        return record.publication(...args);
      },
    };
  };
  const ended = await runForwarder(root, { emit: () => {}, timing, openRecord });
  assert.deepEqual([ended.pass.recorded, liveAtPublication], [1, true]);
});

test('a forwarder asked to stop while it decides ends at the next step of its pass, before it publishes, saying what it decided, its decision kept, and the next forwarder publishes it', async () => {
  const { root, folder, timing } = await boardOf();
  const post = await writePost(folder);
  const stopping = new AbortController();
  let published = false;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      decideAll: async (chooses) => {
        stopping.abort();
        return record.decideAll(chooses);
      },
      publication: (...args) => {
        published = true;
        return record.publication(...args);
      },
    };
  };
  const lines = [];
  const ended = await runForwarder(root, { watch: WATCH_MS, emit: (line) => lines.push(line), timing, openRecord, signal: stopping.signal });
  assert.deepEqual([ended, published, await holds(folder, post), recordFilesIn(folder)], [{ stopped: root }, false, true, []]);
  assert.deepEqual(lines.at(-1), { pass: { recorded: 1, acknowledged: 0, refused: 0 } }, 'the stopped pass says what it decided');
  await runForwarder(root, { emit: () => {}, timing });
  assert.equal((await readViews(folder, (views) => views.message(parseRequestFileName(post.name).message))).post?.text, 'to the critic');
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

for (const { removed, remove } of [
  { removed: 'board folder', remove: (folder) => rmSync(folder.root, { recursive: true, force: true }) },
  { removed: 'own record', remove: (folder) => { for (const name of recordFilesIn(folder)) rmSync(path.join(folder.forwarders, name)); } },
]) {
  test(`a running forwarder whose ${removed} is removed ends at its next renewal, refused no-board, and makes nothing of the board again`, async () => {
    const { root, folder, timing } = await boardOf({ clock: boundedClock(10 * LEASE_MS) });
    const remainsOf = () => (existsSync(folder.forwarders) ? recordFilesIn(folder) : 'no forwarders folder');
    const emit = (line) => { if (Object.hasOwn(line, 'forwarding')) remove(folder); };
    await assert.rejects(runForwarder(root, { watch: WATCH_MS, emit, timing }), (error) => error.code === 'no-board');
    assert.deepEqual([existsSync(root), remainsOf()], removed === 'board folder' ? [false, 'no forwarders folder'] : [true, []]);
  });
}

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
  return post;
}

/** Whether the board's record holds the post the outbox request `post` asked for. */
async function holds(folder, post) {
  const { message } = parseRequestFileName(post.name);
  const record = openRecordForWriting(folder.record, { clock: virtualClock() });
  try {
    return record.post(message) !== undefined;
  } finally {
    record.close();
  }
}

test('a forwarder ending idle that finds a request in its last look takes its record again and decides it', async () => {
  const { root, folder, timing } = await boardOf();
  const first = await writePost(folder);
  let last;
  const openRecord = openRecordWhere(folder, () => { last = writeRequestSynchronously(folder); });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord });
  assert.deepEqual([ended, await holds(folder, first), await holds(folder, last)], [{ stopped: root }, true, true]);
});

test("a forwarder ending idle that finds a request in its last look where another forwarder's record is live ends, leaving the request to that forwarder", async () => {
  const { root, folder, clock, timing } = await boardOf();
  const first = await writePost(folder);
  const other = serialiseForwarderRecord(forwarderRecord('other', clock.now(), 1000 * LEASE_MS));
  let last;
  const openRecord = openRecordWhere(folder, () => {
    last = writeRequestSynchronously(folder);
    writeFileSync(path.join(folder.forwarders, 'other.json'), other);
  });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord });
  assert.deepEqual([ended, await holds(folder, first), await holds(folder, last), recordFilesIn(folder)], [{ stopped: root }, true, false, ['other.json']]);
});

test('an acknowledgement nobody waits on, lying in an outbox, does not keep an idle forwarder from ending', async () => {
  const { root, folder, timing } = await boardOf({ clock: boundedClock(100 * IDLE_MS) });
  const acknowledgement = {
    name: requestFileName({ message: BoardId.fresh(systemClock), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) }),
    text: serialiseRequest(acknowledgeRequest()),
  };
  await writeIntoOutbox(await ownFoldersOf(folder, critic), acknowledgement, { now: () => 0 });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing });
  assert.deepEqual([ended, recordFilesIn(folder), readdirSync(folder.outbox(critic))], [{ stopped: root }, [], [acknowledgement.name]]);
});

test('a forwarder ending idle whose last look finds the record held by a reader takes its record again rather than ending', async () => {
  const { root, folder, timing } = await boardOf();
  let heldAtTheLook = false;
  let passesWithItsRecordAgain = 0;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      available: () => {
        const released = recordFilesIn(folder).length === 0;
        if (released && !heldAtTheLook) {
          heldAtTheLook = true;
          throw new RecordUnavailable(new Error('held by a reader'));
        }
        if (heldAtTheLook && !released) passesWithItsRecordAgain += 1;
        record.available();
      },
    };
  };
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord });
  assert.deepEqual([ended, heldAtTheLook, passesWithItsRecordAgain > 0, recordFilesIn(folder)], [{ stopped: root }, true, true, []]);
});

test('a forwarder waiting to take its record while another connection holds the claim lock stops with the abort of its signal', async (t) => {
  const { root, folder, clock, timing } = await boardOf({ clock: boundedClock(1000) });
  await makeBoardFolder(root, folder.forwarders);
  let letGo;
  const held = new Promise((resolve) => { letGo = resolve; });
  await new Promise((resolve) => {
    underClaimLock(folder.forwarders, { clock: virtualClock() }, () => { resolve(); return held; });
  });
  t.after(() => letGo());
  const stopping = abortedAfterThreeSleeps(clock);
  const lines = [];
  const ended = await runForwarder(root, { watch: WATCH_MS, emit: (line) => lines.push(line), timing, signal: stopping.signal });
  assert.deepEqual([ended, clock.slept.length, lines, recordFilesIn(folder)], [{ stopped: root }, 3, [], []]);
});

test("a running forwarder's record names the process that runs it", async () => {
  const { root, folder, timing } = await boardOf();
  const stopping = new AbortController();
  let named;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      available: () => {
        record.available();
        named ??= readdirSync(folder.forwarders).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(path.join(folder.forwarders, name), 'utf8')).pid);
        stopping.abort();
      },
    };
  };
  await runForwarder(root, { watch: WATCH_MS, emit: () => {}, timing, openRecord, signal: stopping.signal });
  assert.deepEqual(named, [String(process.pid)]);
});
