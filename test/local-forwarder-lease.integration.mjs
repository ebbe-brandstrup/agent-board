import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { isLive, readForwarderLease } from '../src/local/forwarder-record.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { parseRequestFileName } from '../src/forwarder/requests.mjs';
import { readViews } from '../src/local/view-reads.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';
import { boardOf, critic, LEASE_MS, liveHolderAt, WATCH_MS, writePost } from './support/places/local/forwarder-lease-board.mjs';

/*
 * A forwarder's lease as the local board keeps it: renewed while the forwarder waits on a record
 * another connection holds or runs a long pass, ended when the board or the lease is removed, and
 * naming the process that holds it, its start time included where the host reads one. And the order of
 * its pass, as the record it opens sees it.
 */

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

test('views another forwarder left half made or set aside are gone before a request is decided, as the space they hold may be what the decision needs', async () => {
  const { root, folder, timing } = await boardOf();
  await writePost(folder);
  const left = ['.views-being-made-0123', '.views-set-aside-0123'];
  let thereAtTheDecision;
  const openRecord = (file, options) => {
    for (const name of left) {
      mkdirSync(path.join(root, name, 'commits'), { recursive: true });
      writeFileSync(path.join(root, name, 'commits', '1'), 'half a history');
    }
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      decideAll: async (...args) => {
        thereAtTheDecision = readdirSync(root).filter((name) => left.includes(name));
        return record.decideAll(...args);
      },
    };
  };
  const ended = await runForwarder(root, { emit: () => {}, timing, openRecord });
  assert.deepEqual([ended.pass.recorded, thereAtTheDecision], [1, []]);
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
