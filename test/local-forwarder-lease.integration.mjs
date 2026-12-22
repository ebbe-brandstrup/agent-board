import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf, writeInBoard } from '../src/local/board-folders.mjs';
import { boardFolderInThisForm } from '../src/local/folder-opening.mjs';
import { isLive, readForwarderLease, takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { readViews } from '../src/local/view-reads.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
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
/**
 * How long a post waits for its outcome, as the critic and the other member never listen. A forwarder
 * stays while a post waits, so it is the time a case's run takes before its idle end: about a hundred
 * of the forwarder's looks. It outlasts the longest pass a case stretches, 1.2 times the forwarder
 * lease, so a post's outcome lands in a pass after the one that records it.
 */
const UNDELIVERABLE_MS = 2 * LEASE_MS;
const builder = MemberId.parse('run/builder');
const critic = MemberId.parse('run/critic');
const other = MemberId.parse('run/other');

/**
 * A board folder named this build's form, whose grants let the builder address the critic and the
 * other member, and the timing a case runs it on, on `clock`, which states each lease a run waits on.
 */
async function boardOf({ clock = virtualClock() } = {}) {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  await boardFolderInThisForm(root, () => 0);
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic', 'run/other'] }, 'run/critic': {}, 'run/other': {} } }), () => 0);
  return { root, folder, clock, timing: timingOf({ forwarder: LEASE_MS, undeliverable: UNDELIVERABLE_MS }, clock) };
}

/** The holder of the board's forwarder lease where it is live at `now`; undefined where none is. */
const liveHolderAt = async (folder, now) => {
  const lease = await readForwarderLease(folder);
  return isLive(lease, now) ? lease.holder : undefined;
};
/** Claims the board's lease for another forwarder, live for `length` from the clock's time: it lands only once the running forwarder's lease has lapsed or been released. */
const anotherClaims = (folder, clock, length) => takeForwarderLease(folder, { holder: 'another', length, pid: '1' }, { clock });

/** The builder's post to `to`, the critic by default, as the outbox file name and text a command writes. */
function aPost(to = critic) {
  const name = requestFileName({ message: BoardId.fresh(systemClock) });
  return { name, text: serialiseRequest(postRequest({ to, text: `to ${to}` })) };
}

async function writePost(folder, to = critic) {
  const post = aPost(to);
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
  assert.equal((await readViews(folder, (views) => views.message(parseRequestFileName(post.name).message))).post()?.text, `to ${critic}`);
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

test("a forwarder goes on checking the views from the commit its lease says was checked last, whichever forwarder checked it", async () => {
  const { root, folder, clock, timing } = await boardOf();
  for (let post = 0; post < 3; post += 1) {
    await writePost(folder);
    await runForwarder(root, { emit: () => {}, timing });
  }
  const earlier = { holder: 'earlier', length: LEASE_MS, pid: '1' };
  const held = await takeForwarderLease(folder, earlier, { clock });
  earlier.checked = 3;
  await held.renew();
  await held.release();
  await runForwarder(root, { emit: () => {}, timing });
  assert.equal((await readForwarderLease(folder)).checked, 2);
});

/** A host whose look at this process's start time fails `failures` times before it reads it; or one that reads no start times. */
function hostReadingItsStart({ failures = 0, readsStartTimes = true } = {}) {
  let looks = 0;
  return { host: 'the-host', readsStartTimes, observe: async () => (looks++ < failures ? { unreadable: 'the process table could not be read now' } : { running: true, startedAt: '1797064718.853488' }) };
}

/** The lease as it stands when the forwarder opens the record. */
const leaseAtTheOpen = (folder, seen) => (file, options) => {
  seen.push(readForwarderLease(folder));
  return openRecordForWriting(file, options);
};

test('a forwarder whose start time is never read still forwards, and a stop ends it', async () => {
  const { root, timing } = await boardOf({ clock: boundedClock(10 * LEASE_MS) });
  const post = await writePost(boardFolder(root));
  const stopping = new AbortController();
  const lines = [];
  const emit = (line) => {
    lines.push(line);
    if (line.pass?.recorded === 1) stopping.abort();
  };
  const ended = await runForwarder(root, { watch: WATCH_MS, emit, timing, signal: stopping.signal, here: hostReadingItsStart({ failures: Infinity }) });
  assert.deepEqual([ended, await holds(boardFolder(root), post), (await readForwarderLease(boardFolder(root))).startedAt], [{ stopped: root }, true, undefined]);
});

test('a forwarder whose start time cannot be read at first works unnamed, and its lease names its process from the first renewal whose look reads it', async () => {
  const { root, folder, timing } = await boardOf({ clock: boundedClock(10 * LEASE_MS) });
  const stopping = new AbortController();
  const named = [];
  const sleep = timing.clock.sleep;
  timing.clock.sleep = async (...args) => {
    await sleep(...args);
    const lease = await readForwarderLease(folder);
    if (lease?.startedAt !== undefined) {
      named.push(lease);
      stopping.abort();
    }
  };
  const seen = [];
  await runForwarder(root, { watch: WATCH_MS, emit: () => {}, timing, signal: stopping.signal, openRecord: leaseAtTheOpen(folder, seen), here: hostReadingItsStart({ failures: 3 }) });
  assert.deepEqual([(await seen[0]).startedAt, named[0]?.host, named[0]?.startedAt], [undefined, 'the-host', '1797064718.853488']);
});

test('a forwarder on a host that reads no start times opens the record with its lease naming no start time', async () => {
  const { root, folder, timing } = await boardOf();
  const seen = [];
  await runForwarder(root, { emit: () => {}, timing, openRecord: leaseAtTheOpen(folder, seen), here: hostReadingItsStart({ readsStartTimes: false }) });
  assert.equal((await seen[0]).startedAt, undefined);
});

test('a forwarder whose start time is slow to look at and never read keeps its lease live through each look, as each renewal lands before the look', async () => {
  const { root, folder, clock, timing } = await boardOf({ clock: boundedClock(20 * LEASE_MS) });
  const stopping = new AbortController();
  const liveAfterEachLook = [];
  const here = { host: 'the-host', readsStartTimes: true, observe: async () => {
    clock.advance(0.9 * LEASE_MS);
    liveAfterEachLook.push(isLive(await readForwarderLease(folder), clock.now()));
    if (liveAfterEachLook.length === 4) stopping.abort();
    return { unreadable: 'the process table could not be read now' };
  } };
  await runForwarder(root, { watch: WATCH_MS, emit: () => {}, timing, signal: stopping.signal, here });
  assert.deepEqual(liveAfterEachLook, [true, true, true, true]);
});

/** Runs one forwarder pass, then takes the builder's decided requests out of its outbox, as the builder's next command tidies them. */
async function decidedAndTidied(root, folder, timing) {
  await runForwarder(root, { emit: () => {}, timing });
  for (const name of readdirSync(folder.outbox(builder)).filter((each) => each.endsWith('.json'))) rmSync(path.join(folder.outbox(builder), name));
}

/** What `member` reads: its unread, and the text of `post`'s message where it is read at all, or the code a read of it is refused with. */
async function readsOf(member, folder, post) {
  const { message } = parseRequestFileName(post.name);
  return readViews(folder, async (views) => ({ unread: (await views.head(member)).unread, posted: await views.message(message).then((held) => held.post()?.text, (error) => error.code) }));
}
const criticReads = (folder, post) => readsOf(critic, folder, post);

test("a forwarder that finds the mark lost over the views of another history publishes its record again from the first commit, so members read none of the other history", async () => {
  const { root, folder, timing } = await boardOf();
  await writePost(folder);
  await decidedAndTidied(root, folder, timing);
  copyFileSync(folder.record, `${folder.record}.copy`);
  const newer = await writePost(folder);
  await decidedAndTidied(root, folder, timing);
  copyFileSync(`${folder.record}.copy`, folder.record);
  rmSync(folder.views.mark, { recursive: true });
  const refused = { name: requestFileName({ message: BoardId.fresh(systemClock) }), text: serialiseRequest(postRequest({ to: MemberId.parse('run/nobody'), text: 'refused, a commit of the restored record that touches no head' })) };
  await writeIntoOutbox(await ownFoldersOf(folder, builder), refused, { now: () => 0 });
  await runForwarder(root, { emit: () => {}, timing });
  const read = await criticReads(folder, newer);
  assert.deepEqual([read.unread.length, read.posted], [1, undefined]);
});

for (const { mark, done } of [
  { mark: 'kept', done: () => {} },
  { mark: 'lost', done: (folder) => rmSync(folder.views.mark, { recursive: true }) },
  { mark: 'damaged', done: (folder) => writeFileSync(versionFileOf(folder.views.mark), 'garbage') },
]) {
  test(`views left with no record beside them, their mark ${mark}, are set aside when a forwarder makes the record, so members read none of them`, async () => {
    const { root, folder, timing } = await boardOf();
    const before = await writePost(folder, other);
    await decidedAndTidied(root, folder, timing);
    rmSync(folder.record);
    done(folder);
    const after = await writePost(folder);
    await runForwarder(root, { emit: () => {}, timing });
    assert.deepEqual([await readsOf(other, folder, before), await criticReads(folder, after)], [{ unread: [], posted: undefined }, { unread: [parseRequestFileName(after.name).message.toString()], posted: `to ${critic}` }]);
  });
}

/** The file holding the version an owned record's place holds. */
function versionFileOf(place) {
  const [version] = readdirSync(place).filter((name) => /^\d+$/.test(name));
  const [file] = readdirSync(path.join(place, version)).filter((name) => name.endsWith('.json'));
  return path.join(place, version, file);
}
