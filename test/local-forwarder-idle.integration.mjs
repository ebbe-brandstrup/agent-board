import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ownFoldersOf } from '../src/local/board-folders.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { writeIntoOutbox } from '../src/local/outbox.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { writeInBoard } from './support/places/local/board-writes.mjs';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { localMemberRecords } from '../src/local/member-records.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { facts } from '../src/local/shown-messages.mjs';
import { memberRecordOperations } from '../src/member-records.mjs';
import { acknowledgeRequest, ASKS, parseRequestFileName, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timeText } from '../src/time-forms.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { boardOf, builder, critic, IDLE_MS, liveHolderAt, UNDELIVERABLE_MS, WATCH_MS, writePost } from './support/places/local/forwarder-lease-board.mjs';

/*
 * A forwarder run with an idle length, as the local board ends it: not while a message has no outcome,
 * not while another connection holds the record, not for an acknowledgement nobody waits on, and not where its last look finds the
 * record held by a reader or a member newly retired; and what a run does of a retired member's
 * messages, in its one pass and as its passes go on until it ends idle.
 */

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
  const openRecord = () => ({ available: held, whileHeld: held, close: () => {} });
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord, signal: stopping.signal });
  assert.deepEqual([ended, reads, readsWithoutItsRecord], [{ stopped: root }, 200, 0], 'it never let its record go for being idle');
});

/** The state in the undeliverable fact the board shows of the message `name` asked for, undefined where it shows none. */
const undeliverableStateOf = async (folder, name) => (await facts(folder, builder, parseRequestFileName(name).message)).undeliverable?.state;

test('A25 a forwarder past its idle length with an unread message to a deaf member keeps forwarding until its undeliverable fact is written, then ends', async () => {
  const { root, folder, timing } = await boardOf({ clock: boundedClock(100 * IDLE_MS) });
  const { name } = await writePost(folder);
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing });
  assert.deepEqual([ended, await undeliverableStateOf(folder, name)], [{ stopped: root }, 'deaf']);
});

test('a forwarder started after another delivered a message that has no outcome yet keeps forwarding until its undeliverable fact is written, then ends', async () => {
  const { root, folder, timing } = await boardOf({ clock: boundedClock(100 * IDLE_MS) });
  const { name } = await writePost(folder);
  await runForwarder(root, { emit: () => {}, timing });
  assert.equal(await undeliverableStateOf(folder, name), undefined, 'the first left the message without an outcome');
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing });
  assert.deepEqual([ended, await undeliverableStateOf(folder, name)], [{ stopped: root }, 'deaf']);
});

test('a message to a member dropped from the grants while it listens is undeliverable, though they still defined it as the pass that writes so began', async () => {
  const { root, folder, clock, timing } = await boardOf();
  const { name } = await writePost(folder);
  await runForwarder(root, { emit: () => {}, timing });
  await memberRecordOperations(localMemberRecords(folder, timing), { clock, harnessLives: async () => 'unknown', leases: timing.leases }).heartbeat(critic, 2 * UNDELIVERABLE_MS);
  clock.advance(UNDELIVERABLE_MS);
  const onePass = (openRecord) => runForwarder(root, { emit: () => {}, timing, openRecord });
  await onePass();
  assert.equal(await undeliverableStateOf(folder, name), undefined, 'the grants define the critic, which listens');
  await onePass((file, options) => {
    const record = openRecordForWriting(file, options);
    return { ...record, facts: (id) => {
      writeFileSync(path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': {} } }));
      return record.facts(id);
    } };
  });
  assert.equal(await undeliverableStateOf(folder, name), 'listening');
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

/** Changes the board's table to retire the critic to the builder. */
const retireTheCritic = (root, folder) => writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { retiredTo: 'run/builder' } } }), () => 0);

test('a forwarder ending idle whose last look finds a member retired since its last pass takes its record again and returns its messages', async () => {
  const { root, folder, clock, timing } = await boardOf({ clock: boundedClock(100 * IDLE_MS) });
  await writePost(folder);
  let retiredAtTheLook = false;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      available: async () => {
        if (!retiredAtTheLook && (await liveHolderAt(folder, clock.now())) === undefined) {
          retiredAtTheLook = true;
          await retireTheCritic(root, folder);
        }
        record.available();
      },
    };
  };
  const ended = await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord });
  const record = openRecordForWriting(folder.record, { clock });
  try {
    const { posts: awaitingAnOutcome } = record.postedSince(0);
    const returned = record.publication(record.commitNumber()).facts.map(({ kind, text }) => [kind, JSON.parse(text).successor]);
    assert.deepEqual([ended, retiredAtTheLook, awaitingAnOutcome, returned], [{ stopped: root }, true, [], [['returned', builder.toString()]]]);
  } finally {
    record.close();
  }
});

test('a single pass that returns a message counts it among what it recorded and leaves the return published', async () => {
  const { root, folder, timing } = await boardOf();
  const { name } = await writePost(folder);
  const onePass = () => runForwarder(root, { emit: () => {}, timing });
  await onePass();
  await retireTheCritic(root, folder);
  const { pass } = await onePass();
  const shown = await facts(folder, builder, parseRequestFileName(name).message);
  assert.deepEqual([pass, Object.keys(shown).sort()], [{ recorded: 1, acknowledged: 0, refused: 0 }, ['delivered', 'returned']]);
});

test('a message to a member retired since, whose bound for being undeliverable passed while no forwarder ran, is returned by the next pass and not told as undeliverable too', async () => {
  const { root, folder, clock, timing } = await boardOf();
  const { name } = await writePost(folder);
  const onePass = () => runForwarder(root, { emit: () => {}, timing });
  await onePass();
  clock.advance(UNDELIVERABLE_MS);
  await retireTheCritic(root, folder);
  await onePass();
  assert.deepEqual(Object.keys(await facts(folder, builder, parseRequestFileName(name).message)).sort(), ['delivered', 'returned']);
});

test("A68 a message to a retired member that another forwarder records once the run has settled the member is returned by the run's next pass", async () => {
  const { root, folder, clock, timing } = await boardOf({ clock: boundedClock(100 * IDLE_MS) });
  await retireTheCritic(root, folder);
  const late = BoardId.fresh(systemClock);
  const at = timeText(clock.now());
  const recordedUnderOlderTables = { outcome: 'recorded', records: [newPost({ id: late, from: builder, to: critic, text: 'late', verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: late, by: builder, at })] };
  let passes = 0;
  const openRecord = (file, options) => {
    const record = openRecordForWriting(file, options);
    return {
      ...record,
      available: async () => {
        passes += 1;
        if (passes === 3) await record.decide(() => recordedUnderOlderTables);
        record.available();
      },
    };
  };
  await runForwarder(root, { watch: WATCH_MS, idle: IDLE_MS, emit: () => {}, timing, openRecord });
  const record = openRecordForWriting(folder.record, { clock });
  try {
    assert.deepEqual([Object.keys(record.facts(late)).sort(), record.unreadTo(critic)], [['delivered', 'returned'], []]);
  } finally {
    record.close();
  }
});
