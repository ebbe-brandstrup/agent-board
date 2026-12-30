import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { commandPath } from './support/places/commands.mjs';
import { endBoardProcesses } from './support/places/local/started-forwarders.mjs';
import { withNoForwarder } from './support/places/local/board-factory.mjs';
import { publish, recordMadeWhereThereIsNone } from '../src/local/publication.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { meaningOfQueued, newFact, newPost } from '../src/records.mjs';
import { ASKS, parseRequestFileName } from '../src/forwarder/requests.mjs';
import { boardFolderInThisForm } from '../src/local/folder-opening.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { allInTurn } from './support/places/run-board.mjs';
import { withoutBoardEntry } from './support/values/local/without-board-entry.mjs';
import { boundedClock, systemTiming, virtualClock } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';

const newScratch = scratchFolders('board-held-');

const ONE_MINUTE = 60_000;
const START = msOfTime('2026-12-08T10:00:00.000Z');
const timingOn = (clock) => timingOf(undefined, clock);
/** Records a post and its delivered fact, and publishes the record's views, as a forwarder's pass does. */
async function recordedAndPublished(folder, { id, from, to, text }) {
  const at = timeText(START);
  const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
  try {
    await record.decide(() => ({ outcome: 'recorded', records: [newPost({ id, from, to, text, verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: from, at })] }));
    await publish(folder, record, { now: systemTiming.clock.now });
  } finally {
    record.close();
  }
}

/**
 * A board folder named this build's form, holding a record, made as a forwarder makes it, with what its board is opened with in this process (`context`):
 * a command with no `board` entry beside it, so no forwarder is started on it.
 */
async function boardHolding() {
  const scratch = await newScratch();
  const root = path.join(scratch, 'board');
  await boardFolderInThisForm(root, systemTiming.clock.now);
  const folder = boardFolder(root);
  await recordMadeWhereThereIsNone(folder, { clock: systemTiming.clock });
  const context = withoutBoardEntry(scratch);
  return { root, folder, scratch, context };
}

test('a read while another connection holds the record answers at once from the last views, waiting on no clock', async () => {
  const { root, folder, context } = await boardHolding();
  const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'members.json'), JSON.stringify({ members: { [builder]: { address: [critic] }, [critic]: {} } }));
  const id = BoardId.fresh(systemClock);
  await recordedAndPublished(folder, { id, from: builder, to: critic, text: 'published before the record was held' });
  const { DatabaseSync } = await loadSqlite();
  const holder = new DatabaseSync(folder.record);
  holder.exec('BEGIN EXCLUSIVE');
  const clock = boundedClock(2 * ONE_MINUTE, START);
  try {
    const facts = await openLocalBoard(root, timingOn(clock), context).port.facts(critic, id);
    assert.equal(facts.delivered, timeText(START));
  } finally {
    holder.close();
  }
  assert.deepEqual(clock.slept, []);
});

test("a reader that posts to no one is given the records after a position, through the board's clock", async () => {
  const { root, folder, context } = await boardHolding();
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'recorder.json'), JSON.stringify({ members: { 'run/recorder': { read: ['run/builder'] } } }));
  const { records, position } = await openLocalBoard(root, timingOn(boundedClock(2 * ONE_MINUTE, START)), context).port.records(MemberId.parse('run/recorder'));
  assert.deepEqual([records, typeof position], [[], 'string']);
});

test("a post under an id the board holds for a post its sender may not read is not seen as that post: it is queued for the forwarder to refuse", async () => {
  const { root, folder, context } = await boardHolding();
  const [builder, critic, outsider] = ['run/builder', 'run/critic', 'run/outsider'].map((id) => MemberId.parse(id));
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'members.json'), JSON.stringify({ members: { [builder]: { address: [critic] }, [critic]: {}, [outsider]: { address: [critic] } } }));
  const id = BoardId.fresh(systemClock);
  await recordedAndPublished(folder, { id, from: builder, to: critic, text: 'private' });
  const answer = await openLocalBoard(root, timingOn(boundedClock(2 * ONE_MINUTE, START)), context).port.post({ from: outsider, to: critic, text: 'mine', id });
  assert.deepEqual(answer, { id, queued: 'no-forwarder', means: meaningOfQueued('post', 'no-forwarder') });
});

test("a taken message's acknowledgement is a request in its recipient's outbox, and the message is not taken again while it waits", async () => {
  const scratch = await newScratch();
  const root = path.join(scratch, 'board');
  await boardFolderInThisForm(root, systemTiming.clock.now);
  const folder = boardFolder(root);
  const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'members.json'), JSON.stringify({ members: { [builder]: { address: [critic] }, [critic]: {} } }));
  const id = BoardId.fresh(systemClock);
  await recordedAndPublished(folder, { id, from: builder, to: critic, text: 'take me' });
  const { port: board } = openLocalBoard(root, systemTiming, withoutBoardEntry(scratch));
  const taken = await board.take(critic, { timeout: 0 });
  assert.equal(taken.message.id.toString(), id.toString());
  await taken.ack();
  const asked = (await readdir(folder.outbox(critic))).map((name) => parseRequestFileName(name));
  assert.deepEqual(asked.map(({ message, fact }) => [message.toString(), fact]), [[id.toString(), ASKS.acknowledge]]);
  assert.equal(await board.take(critic, { timeout: 0 }), undefined);
});

test("a board whose first ask for a forwarder fails, as where the board's forwarder lease cannot be read, asks again at its next operation, which answers once the fault is gone", { skip: userInfo().uid === 0 && 'root may read every file, whatever its mode' }, async () => {
  const { root, scratch } = await boardHolding();
  const config = path.join(scratch, 'config.json');
  await writeFile(config, JSON.stringify({ adapter: 'local', folder: root }));
  const folder = boardFolder(root);
  await mkdir(folder.grants, { recursive: true });
  await writeFile(path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/critic': {} } }));
  await mkdir(folder.forwarders, { recursive: true });
  await takeForwarderLease(folder, { holder: 'another', length: 60_000, pid: '1' }, { clock: virtualClock(msOfTime('2100-01-01T00:00:00.000Z')) });
  const { port: board } = openLocalBoard(root, systemTiming, { running: commandPath('board'), env: await withNoForwarder({ ...process.env, BOARD_CONFIG: config, BOARD_STATE: path.join(scratch, 'state') }, scratch) });
  const critic = MemberId.parse('run/critic');
  try {
    await chmod(folder.forwarderLease, 0o000);
    await assert.rejects(board.take(critic, { timeout: 0 }), (error) => error?.code === 'bad-record');
    await chmod(folder.forwarderLease, 0o755);
    assert.equal(await board.take(critic, { timeout: 0 }), undefined);
  } finally {
    await allInTurn([() => chmod(folder.forwarderLease, 0o755), () => endBoardProcesses(root)]);
  }
});
