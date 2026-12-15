import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf, writeInBoard } from '../src/local/board-folders.mjs';
import { isLive, readForwarderLease, takeForwarderLease } from '../src/local/forwarder-record.mjs';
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

/** The holder of the board's forwarder lease where it is live at `now`; undefined where none is. */
const liveHolderAt = async (folder, now) => {
  const lease = await readForwarderLease(folder);
  return isLive(lease, now) ? lease.holder : undefined;
};
/** Claims the board's lease for another forwarder, live for `length` from the clock's time: it lands only once the running forwarder's lease has lapsed or been released. */
const anotherClaims = (folder, clock, length) => takeForwarderLease(folder, { holder: 'another', length, pid: '1' }, { clock });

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

/** The expiries the board's forwarder lease holds, noted each time the clock sleeps. */
function noteExpiriesOnSleep(clock, folder) {
  const untils = new Set();
  const sleep = clock.sleep;
  clock.sleep = async (...args) => {
    await sleep(...args);
    const lease = await readForwarderLease(folder);
    if (lease !== undefined) untils.add(lease.until);
  };
  return untils;
}

test("a forwarder waiting to open the record another connection holds keeps its record renewed", async () => {
  const { root, folder, clock, timing } = await boardOf();
  const untils = noteExpiriesOnSleep(clock, folder);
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
  const untils = noteExpiriesOnSleep(clock, folder);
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
      publication: async (...args) => {
        clock.advance(0.6 * LEASE_MS);
        liveAtPublication = (await liveHolderAt(folder, clock.now())) !== undefined;
        return record.publication(...args);
      },
    };
  };
  const ended = await runForwarder(root, { emit: () => {}, timing, openRecord });
  assert.deepEqual([ended.pass.recorded, liveAtPublication], [1, true]);
});

test('a forwarder asked to stop while it decides ends at the next step of its pass, before it publishes, saying what it decided, its decision kept, and the next forwarder publishes it', async () => {
  const { root, folder, clock, timing } = await boardOf();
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
  assert.deepEqual([ended, published, await holds(folder, post), await liveHolderAt(folder, clock.now())], [{ stopped: root }, false, true, undefined]);
  assert.deepEqual(lines.at(-1), { pass: { recorded: 1, acknowledged: 0, refused: 0 } }, 'the stopped pass says what it decided');
  await runForwarder(root, { emit: () => {}, timing });
  assert.equal((await readViews(folder, (views) => views.message(parseRequestFileName(post.name).message))).post?.text, 'to the critic');
});

test("a forwarder whose lease another claimed once it lapsed ends at its next renewal, refused forwarder-running, and the other's lease is left live", async () => {
  const { root, folder, clock, timing } = await boardOf();
  const openRecord = (file, options) => openRecordForWriting(file, options);
  const sleep = clock.sleep;
  let claimed = false;
  clock.sleep = async (...args) => {
    if (!claimed) {
      claimed = true;
      clock.advance(LEASE_MS);
      await anotherClaims(folder, clock, 10 * LEASE_MS);
    }
    return sleep(...args);
  };
  await assert.rejects(runForwarder(root, { watch: WATCH_MS, emit: () => {}, timing, openRecord }), (error) => error.code === 'forwarder-running');
  assert.equal(await liveHolderAt(folder, clock.now()), 'another');
});

for (const { removed, remove } of [
  { removed: 'board folder', remove: (folder) => rmSync(folder.root, { recursive: true, force: true }) },
  { removed: 'lease', remove: (folder) => rmSync(folder.forwarderLease, { recursive: true }) },
]) {
  test(`a running forwarder whose ${removed} is removed ends at its next renewal, refused no-board, and makes nothing of the board again`, async () => {
    const { root, folder, timing } = await boardOf({ clock: boundedClock(10 * LEASE_MS) });
    const remainsOf = () => (existsSync(folder.forwarders) ? readdirSync(folder.forwarders) : 'no forwarders folder');
    const emit = (line) => { if (Object.hasOwn(line, 'forwarding')) remove(folder); };
    await assert.rejects(runForwarder(root, { watch: WATCH_MS, emit, timing }), (error) => error.code === 'no-board');
    assert.deepEqual([existsSync(root), remainsOf()], removed === 'board folder' ? [false, 'no forwarders folder'] : [true, []]);
  });
}

test('a forwarder run with an idle length ends once it has taken no request for that long, its lease let go', async () => {
  const { root, folder, clock, timing } = await boardOf();
  const lines = [];
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: (line) => lines.push(line), timing });
  assert.deepEqual([ended, lines, await liveHolderAt(folder, clock.now())], [{ stopped: root }, [{ forwarding: root }], undefined]);
});

test('a forwarder whose record is held by another connection is not idle, however long it waits', async () => {
  const { root, folder, clock, timing } = await boardOf();
  await writePost(folder);
  const stopping = new AbortController();
  let reads = 0;
  let readsWithoutItsRecord = 0;
  const held = async () => {
    reads += 1;
    if ((await liveHolderAt(folder, clock.now())) === undefined) readsWithoutItsRecord += 1;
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
function openRecordWhere(folder, clock, atTheLook) {
  return (file, options) => {
    const record = openRecordForWriting(file, options);
    let looked = false;
    return {
      ...record,
      available: async () => {
        record.available();
        const released = (await liveHolderAt(folder, clock.now())) === undefined;
        if (!released || looked) return;
        looked = true;
        await atTheLook();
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
  const { root, folder, clock, timing } = await boardOf();
  const first = await writePost(folder);
  let last;
  const openRecord = openRecordWhere(folder, clock, () => { last = writeRequestSynchronously(folder); });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord });
  assert.deepEqual([ended, await holds(folder, first), await holds(folder, last)], [{ stopped: root }, true, true]);
});

test("a forwarder ending idle that finds a request in its last look where another forwarder's record is live ends, leaving the request to that forwarder", async () => {
  const { root, folder, clock, timing } = await boardOf();
  const first = await writePost(folder);
  let last;
  const openRecord = openRecordWhere(folder, clock, async () => {
    last = writeRequestSynchronously(folder);
    await anotherClaims(folder, clock, 1000 * LEASE_MS);
  });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord });
  assert.deepEqual([ended, await holds(folder, first), await holds(folder, last), await liveHolderAt(folder, clock.now())], [{ stopped: root }, true, false, 'another']);
});

test('an acknowledgement nobody waits on, lying in an outbox, does not keep an idle forwarder from ending', async () => {
  const { root, folder, clock, timing } = await boardOf({ clock: boundedClock(100 * IDLE_MS) });
  const acknowledgement = {
    name: requestFileName({ message: BoardId.fresh(systemClock), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) }),
    text: serialiseRequest(acknowledgeRequest()),
  };
  await writeIntoOutbox(await ownFoldersOf(folder, critic), acknowledgement, { now: () => 0 });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing });
  assert.deepEqual([ended, await liveHolderAt(folder, clock.now()), readdirSync(folder.outbox(critic))], [{ stopped: root }, undefined, [acknowledgement.name]]);
});

test('a forwarder ending idle whose last look finds the record held by a reader takes its record again rather than ending', async () => {
  const { root, folder, clock, timing } = await boardOf();
  let heldAtTheLook = false;
  let passesWithItsRecordAgain = 0;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      available: async () => {
        const released = (await liveHolderAt(folder, clock.now())) === undefined;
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
  assert.deepEqual([ended, heldAtTheLook, passesWithItsRecordAgain > 0, await liveHolderAt(folder, clock.now())], [{ stopped: root }, true, true, undefined]);
});

test("a running forwarder's lease names the process that runs it", async () => {
  const { root, folder, timing } = await boardOf();
  const stopping = new AbortController();
  let named;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      available: async () => {
        record.available();
        named ??= (await readForwarderLease(folder)).pid;
        stopping.abort();
      },
    };
  };
  await runForwarder(root, { watch: WATCH_MS, emit: () => {}, timing, openRecord, signal: stopping.signal });
  assert.equal(named, String(process.pid));
});
