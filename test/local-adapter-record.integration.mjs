import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { answerFromRecord } from '../src/local/record-reads.mjs';
import { forwarderStarter } from '../src/local/forwarder-starter.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { openRecordForWriting, RecordUnavailable } from '../src/local/record-store.mjs';
import { forwarderRecord, serialiseForwarderRecord } from '../src/local/forwarder-record.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { ASKS, parseRequestFileName } from '../src/forwarder/requests.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { withoutBoardEntry } from './support/values/local/without-board-entry.mjs';
import { commandPath } from './support/places/commands.mjs';
import { endBoardProcesses } from './support/places/local/started-forwarders.mjs';
import { boundedClock, systemTiming } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';

const newScratch = scratchFolders('board-held-');

const ONE_MINUTE = 60_000;
const START = msOfTime('2026-12-08T10:00:00.000Z');
const timingOn = (clock) => timingOf(undefined, clock);
/** A virtual clock that calls `after` each time it has slept. */
function clockWatching(after) {
  const clock = boundedClock(2 * ONE_MINUTE, START);
  return { ...clock, sleep: async (ms, options) => { await clock.sleep(ms, options); after(clock); } };
}

/** A record a forwarder that is gone left mid-commit, as a read finds it. */
const leftUnfinished = () => new RecordUnavailable(Object.assign(new Error('the rollback journal is hot'), { errcode: 776 }));

/**
 * A board folder holding a record, and a forwarder's record live for `lease` from the start where
 * `lease` is given, with what its board is opened with in this process (`context`): a command with no
 * `board` entry beside it, so no forwarder is started on it.
 */
async function boardHolding({ lease } = {}) {
  const scratch = await newScratch();
  const root = path.join(scratch, 'board');
  await mkdir(root);
  const folder = boardFolder(root);
  openRecordForWriting(folder.record, { clock: systemTiming.clock }).close();
  if (lease !== undefined) {
    await mkdir(folder.forwarders, { recursive: true });
    await writeFile(path.join(folder.forwarders, 'forwarder.json'), serialiseForwarderRecord(forwarderRecord('forwarder', START, lease)));
  }
  const context = withoutBoardEntry(scratch);
  return { root, folder, scratch, context, timingAndStarter: (timing) => ({ timing, starter: forwarderStarter(root, { timing, ...context }) }) };
}

test('a command that finds the record held waits for it on its clock however long the clock runs, and answers once it is let go', async () => {
  const { root, folder, context } = await boardHolding();
  const { DatabaseSync } = await loadSqlite();
  const holder = new DatabaseSync(folder.record);
  holder.exec('BEGIN EXCLUSIVE');
  const clock = clockWatching((moved) => { if (moved.now() >= START + ONE_MINUTE && holder.isTransaction) holder.exec('ROLLBACK'); });
  try {
    assert.deepEqual(await openLocalBoard(root, timingOn(clock), context).facts(MemberId.parse('run/critic'), BoardId.fresh(systemClock)), {});
  } finally {
    if (holder.isTransaction) holder.exec('ROLLBACK');
    holder.close();
  }
  assert.ok(clock.now() >= START + ONE_MINUTE);
});

test("a reader that posts to no one is given the records after a position, through the board's clock", async () => {
  const { root, folder, context } = await boardHolding();
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'recorder.json'), JSON.stringify({ members: { 'run/recorder': { read: ['run/builder'] } } }));
  const { records, position } = await openLocalBoard(root, timingOn(boundedClock(2 * ONE_MINUTE, START)), context).records(MemberId.parse('run/recorder'));
  assert.deepEqual([records, typeof position], [[], 'string']);
});

test("a post under an id the board holds for a post its sender may not read is not seen as that post: it is queued for the forwarder to refuse", async () => {
  const { root, folder, context } = await boardHolding();
  const [builder, critic, outsider] = ['run/builder', 'run/critic', 'run/outsider'].map((id) => MemberId.parse(id));
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'members.json'), JSON.stringify({ members: { [builder]: { address: [critic] }, [critic]: {}, [outsider]: { address: [critic] } } }));
  const id = BoardId.fresh(systemClock);
  const at = timeText(START);
  const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
  await record.decide(() => ({ outcome: 'recorded', records: [newPost({ id, from: builder, to: critic, text: 'private', verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: builder, at })] }));
  record.close();
  const answer = await openLocalBoard(root, timingOn(boundedClock(2 * ONE_MINUTE, START)), context).post({ from: outsider, to: critic, text: 'mine', id });
  assert.deepEqual(answer, { id, queued: 'no-forwarder' });
});

test("a query over a record a stopped forwarder left mid-commit waits while a forwarder's record is live", async () => {
  const { folder, timingAndStarter } = await boardHolding({ lease: 3_600_000 });
  const clock = boundedClock(2 * ONE_MINUTE, START);
  const answer = await answerFromRecord(folder, () => {
    if (clock.now() < START + ONE_MINUTE) throw leftUnfinished();
    return 'answered';
  }, timingAndStarter(timingOn(clock)));
  assert.equal(answer, 'answered');
});

test("a query over a record left mid-commit asks whether a forwarder is live once in a slice of the lease, not at each try", async () => {
  const { folder, timingAndStarter } = await boardHolding({ lease: 60_000 });
  const clock = boundedClock(2 * ONE_MINUTE, START);
  const goneAfterOneSecond = { ...clock, sleep: async (ms, options) => {
    if (clock.now() >= START + 1_000) await rm(folder.forwarders, { recursive: true, force: true });
    return clock.sleep(ms, options);
  } };
  await assert.rejects(answerFromRecord(folder, () => { throw leftUnfinished(); }, timingAndStarter(timingOf({ forwarder: 60_000 }, goneAfterOneSecond))), (error) => error.code === 'no-board');
  assert.ok(clock.now() >= START + 15_000, `noticed after ${clock.now() - START} ms, before a slice of the lease`);
});

test("a query over a record left mid-commit refuses no-board, naming that a forwarder must run, once no forwarder's record is live and none could be started, as its lease says and not a clock", async () => {
  const { folder, timingAndStarter } = await boardHolding({ lease: 60_000 });
  const clock = boundedClock(2 * ONE_MINUTE, START);
  await assert.rejects(answerFromRecord(folder, () => { throw leftUnfinished(); }, timingAndStarter(timingOn(clock))), (error) => error.code === 'no-board' && /a running forwarder finishes what a stopped one left/.test(error.message));
  assert.ok(clock.now() >= START + 60_000 && clock.now() < START + 60_000 + 15_000, `${clock.now() - START} ms`);
});

test('a query over a record left mid-commit with no forwarder at all, and none to be started, refuses at once', async () => {
  const { folder, timingAndStarter } = await boardHolding();
  const clock = boundedClock(2 * ONE_MINUTE, START);
  await assert.rejects(answerFromRecord(folder, () => { throw leftUnfinished(); }, timingAndStarter(timingOn(clock))), (error) => error.code === 'no-board');
  assert.deepEqual(clock.slept, []);
});

test("a receiver's look at a record left mid-commit with no forwarder live, and none to be started, is nothing yet, not a refusal", async () => {
  const { folder, timingAndStarter } = await boardHolding();
  const clock = boundedClock(2 * ONE_MINUTE, START);
  assert.equal(await answerFromRecord(folder, () => { throw leftUnfinished(); }, { ...timingAndStarter(timingOn(clock)), orElse: () => 'nothing yet' }), 'nothing yet');
});

test("a taken message's acknowledgement is a request in its recipient's outbox, and the message is not taken again while it waits", async () => {
  const scratch = await newScratch();
  const root = path.join(scratch, 'board');
  await mkdir(root);
  const folder = boardFolder(root);
  const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
  const id = BoardId.fresh(systemClock);
  const at = timeText(START);
  const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
  await record.decide(() => ({ outcome: 'recorded', records: [newPost({ id, from: builder, to: critic, text: 'take me', verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: builder, at })] }));
  record.close();
  const board = openLocalBoard(root, systemTiming, withoutBoardEntry(scratch));
  const taken = await board.take(critic, { timeout: 0 });
  assert.equal(taken.message.id.toString(), id.toString());
  await taken.ack();
  const asked = (await readdir(folder.outbox(critic))).map((name) => parseRequestFileName(name));
  assert.deepEqual(asked.map(({ message, fact }) => [message.toString(), fact]), [[id.toString(), ASKS.acknowledge]]);
  assert.equal(await board.take(critic, { timeout: 0 }), undefined);
});

test('a query over a record left mid-commit with no forwarder live has one started by the board, and answers once that forwarder is live', async () => {
  const { root, folder, scratch } = await boardHolding();
  const config = path.join(scratch, 'config.json');
  await writeFile(config, JSON.stringify({ folder: root }));
  const timing = timingOf({ forwarder: 3_600_000 }, systemClock);
  const starter = forwarderStarter(root, { timing, running: commandPath('board'), env: { ...process.env, BOARD_CONFIG: config } });
  const aForwarderHoldsTheLease = () => existsSync(folder.forwarders) && readdirSync(folder.forwarders).some((name) => name.endsWith('.json'));
  try {
    const answer = await answerFromRecord(folder, () => {
      if (!aForwarderHoldsTheLease()) throw leftUnfinished();
      return 'answered';
    }, { timing, starter });
    assert.equal(answer, 'answered');
  } finally {
    await endBoardProcesses(root);
  }
});

test("a board whose first ask for a forwarder fails, as where its forwarders can't be read, asks again at its next operation, which answers once the fault is gone", { skip: userInfo().uid === 0 && 'root reads every folder, whatever its mode' }, async () => {
  const { root, folder, context } = await boardHolding();
  await mkdir(folder.forwarders, { mode: 0o000 });
  const board = openLocalBoard(root, systemTiming, context);
  const critic = MemberId.parse('run/critic');
  try {
    await assert.rejects(board.present(critic), (error) => error?.code === 'EACCES');
  } finally {
    await chmod(folder.forwarders, 0o755);
  }
  assert.equal(await board.present(critic), false);
});
