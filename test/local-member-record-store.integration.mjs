import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf, writerInOwnFolders } from '../src/local/board-folders.mjs';
import { localMemberRecords } from '../src/local/member-records.mjs';
import { commitOwnedRecord } from '../src/local/owned-record.mjs';
import { BoardId } from '../src/ids.mjs';
import { applyBaseline, applyLayer } from '../src/member-events.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { virtualClock } from './support/values/clock.mjs';

const newFolder = scratchFolders('member-record-store-');
const critic = MemberId.parse('run/critic');
const session = SessionId.parse('the-session');
const waiter = BoardId.parse('01JF0000000000000000000000');
/** Instants the events carry, taken from no clock. */
const AT_MS = 1_700_000_000_000;
const FAR_AHEAD_MS = 4_102_444_800_000;
const arming = { kind: 'waiter-armed', session, at: AT_MS, waiter, until: FAR_AHEAD_MS };
const turnStarted = { kind: 'turn-started', session, at: AT_MS + 1, turnLease: FAR_AHEAD_MS - AT_MS };

test('of two writes made on one version, the one that lands second is made again on the record the first wrote, so both land', async () => {
  const store = localMemberRecords(boardFolder(await newFolder()), { clock: virtualClock() });
  let firstWritten;
  const first = new Promise((resolve) => { firstWritten = resolve; });
  const seenBySecond = [];
  const second = store.change(critic, async (record) => {
    seenBySecond.push(record);
    if (seenBySecond.length === 1) await first;
    return applyLayer(record, turnStarted);
  });
  firstWritten(await store.change(critic, (record) => applyBaseline(record, arming)));
  const written = await second;
  const armed = await first;
  assert.deepEqual(seenBySecond, [undefined, armed], 'the second write was made again on the record the first wrote');
  assert.deepEqual(written, applyLayer(armed, turnStarted));
  assert.deepEqual(await store.read(critic), written);
  assert.deepEqual([written.waiter, written.turn], [waiter.toString(), 'in']);
});

test('a change that leaves the record as it read it is made again where another write landed since the read, and answers the record that write left', async () => {
  const store = localMemberRecords(boardFolder(await newFolder()), { clock: virtualClock() });
  const armed = await store.change(critic, (record) => applyBaseline(record, arming));
  const seen = [];
  const answered = await store.change(critic, async (record) => {
    seen.push(record);
    if (seen.length === 1) await store.change(critic, (current) => applyLayer(current, turnStarted));
    return record;
  });
  const started = applyLayer(armed, turnStarted);
  assert.deepEqual(seen, [armed, started]);
  assert.deepEqual(answered, started);
  assert.deepEqual(await store.read(critic), started);
});

test('a place whose first writer died once it had made it, before its first version landed, is read as no record, and the next write lands', async () => {
  const folder = boardFolder(await newFolder());
  const store = localMemberRecords(folder, { clock: virtualClock() });
  const own = await ownFoldersOf(folder, critic);
  const died = new Error('the first writer died before its first version landed');
  await assert.rejects(commitOwnedRecord(writerInOwnFolders(own), own.memberRecord, -1, 'never landed', () => AT_MS, { beforeLanding: () => { throw died; } }), died);
  assert.deepEqual(await readdir(folder.memberRecord(critic)), ['-1']);
  assert.equal(await store.read(critic), undefined);
  const armed = await store.change(critic, (record) => applyBaseline(record, arming));
  assert.equal(armed.waiter, waiter.toString());
  assert.deepEqual(await store.read(critic), armed);
});

test('a place left holding no whole version, by something other than a write, is read as no record, and a write of it is refused as bad-record rather than tried without end', async () => {
  const folder = boardFolder(await newFolder());
  const store = localMemberRecords(folder, { clock: virtualClock() });
  await mkdir(path.join(folder.memberRecord(critic), '3'), { recursive: true });
  assert.equal(await store.read(critic), undefined);
  let tries = 0;
  const armingAtMostThrice = (record) => {
    tries += 1;
    if (tries > 3) throw new Error(`the write was tried ${tries} times on a place that holds no whole version`);
    return applyBaseline(record, arming);
  };
  await assert.rejects(store.change(critic, armingAtMostThrice), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /holds no whole version/.test(error.message));
});
