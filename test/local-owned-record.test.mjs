import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf, writerInBoard, writerInOwnFolders } from '../src/local/board-folders.mjs';
import { clearStaleTemporaries } from '../src/local/files.mjs';
import { commitOwnedRecord, readOwnedRecord } from '../src/local/owned-record.mjs';
import { MemberId } from '../src/member-id.mjs';
import { scratchFolders } from './scratch.mjs';

const newFolder = scratchFolders('owned-record-');
/** Stamps the writes' temporary files; no case here meets a stale one. */
const now = () => 1_700_000_000_000;
/** How long a temporary lives before a sweep takes it for a crashed write's. */
const STALE_AFTER_MS = 60_000;
/** The own folders of a member of a fresh board whose grants name no user, and the place of its record. */
const newRecord = async () => {
  const own = await ownFoldersOf(boardFolder(await newFolder()), MemberId.parse('run/critic'));
  return { own, place: own.memberRecord };
};
const commit = (own, place, version, text, options) => commitOwnedRecord(writerInOwnFolders(own), place, version, text, now, options);

test('a place no write has reached holds no record, and the first commit lands as version 0, read whole', async () => {
  const { own, place } = await newRecord();
  assert.deepEqual(await readOwnedRecord(place), { text: undefined, version: -1 });
  assert.equal(await commit(own, place, -1, 'the first'), true);
  assert.deepEqual(await readOwnedRecord(place), { text: 'the first', version: 0 });
});

test('a commit on a version other commits have since passed over is refused and writes nothing, however many came between', async () => {
  const { own, place } = await newRecord();
  for (const [version, text] of [[-1, 'v0'], [0, 'v1'], [1, 'v2'], [2, 'v3']]) assert.equal(await commit(own, place, version, text), true, text);
  for (const stale of [-1, 0, 1, 2]) assert.equal(await commit(own, place, stale, `on ${stale}`), false, `on ${stale}`);
  assert.deepEqual(await readOwnedRecord(place), { text: 'v3', version: 3 });
});

test('a commit on a version no commit has reached is refused and writes nothing', async () => {
  const { own, place } = await newRecord();
  assert.equal(await commit(own, place, 0, 'on a version that is not there'), false);
  assert.equal(await commit(own, place, -1, 'v0'), true);
  for (const ahead of [1, 4]) assert.equal(await commit(own, place, ahead, `on ${ahead}, ahead of the record`), false, `on ${ahead}`);
  assert.deepEqual(await readOwnedRecord(place), { text: 'v0', version: 0 });
});

for (const [which, before] of [['its first', []], ['a later', ['v0', 'v1']]]) {
  test(`a writer stopped once ${which} write has landed, before the rest of it, holds back no reader and no other writer`, async () => {
    const { own, place } = await newRecord();
    for (const [version, text] of before.entries()) await commit(own, place, version - 1, text);
    const landed = before.length;
    const meanwhile = {};
    const committed = await commit(own, place, landed - 1, 'the stopped one', {
      afterLanding: async () => {
        meanwhile.read = await readOwnedRecord(place);
        meanwhile.committed = await commit(own, place, landed, 'written meanwhile');
        meanwhile.readAfter = await readOwnedRecord(place);
      },
    });
    assert.deepEqual(meanwhile, {
      read: { text: 'the stopped one', version: landed },
      committed: true,
      readAfter: { text: 'written meanwhile', version: landed + 1 },
    });
    assert.equal(committed, true);
    assert.deepEqual(await readOwnedRecord(place), { text: 'written meanwhile', version: landed + 1 });
  });
}

test('a first writer stopped once it has made the place, before its first version lands, holds back no reader and no other writer', async () => {
  const { own, place } = await newRecord();
  const meanwhile = {};
  const committed = await commit(own, place, -1, 'the stopped one', {
    beforeLanding: async () => {
      if (meanwhile.read !== undefined) return;
      meanwhile.place = await readdir(place);
      meanwhile.read = await readOwnedRecord(place);
      meanwhile.committed = await commit(own, place, -1, 'written meanwhile');
    },
  });
  assert.deepEqual(meanwhile, { place: ['-1'], read: { text: undefined, version: -1 }, committed: true });
  assert.equal(committed, false);
  assert.deepEqual(await readOwnedRecord(place), { text: 'written meanwhile', version: 0 });
});

test('once a write is done, the place holds its version alone', async () => {
  const { own, place } = await newRecord();
  for (const [version, text] of ['v0', 'v1', 'v2', 'v3', 'v4'].entries()) await commit(own, place, version - 1, text);
  const folders = await readdir(place);
  assert.deepEqual(folders, ['4']);
  assert.deepEqual(await readdir(path.join(place, '4')), ['4.json']);
});

test('a folder a writer moved on and stopped before it pruned is pruned by the next commit, which leaves its version alone', async () => {
  const { own, place } = await newRecord();
  for (const [version, text] of ['v0', 'v1', 'v2'].entries()) await commit(own, place, version - 1, text);
  await writeFile(path.join(place, '2', '1.json'), 'v1');
  assert.equal(await commit(own, place, 2, 'v3'), true);
  assert.deepEqual(await readdir(place), ['3']);
  assert.deepEqual(await readdir(path.join(place, '3')), ['3.json']);
  assert.deepEqual(await readOwnedRecord(place), { text: 'v3', version: 3 });
});

for (const [which, before] of [['the first version', []], ['a later version', ['v0']]]) test(`a commit on ${which} whose temporary is swept as a crashed write's before it lands is written again and lands once`, async () => {
  const { own, place } = await newRecord();
  for (const [version, text] of before.entries()) await commit(own, place, version - 1, text);
  const on = before.length - 1;
  let swept = 0;
  const beforeLanding = async () => {
    if (swept > 0) return;
    swept += 1;
    await clearStaleTemporaries([own.state], now() + STALE_AFTER_MS + 1, STALE_AFTER_MS);
  };
  assert.equal(await commit(own, place, on, 'swept once', { beforeLanding }), true);
  assert.equal(swept, 1);
  assert.deepEqual(await readOwnedRecord(place), { text: 'swept once', version: on + 1 });
  assert.deepEqual((await readdir(own.state)).filter((name) => name.endsWith('.tmp')), [], 'no temporary is left behind');
});

for (const [which, before] of [['the first version', []], ['a later version', ['v0', 'v1']]]) {
  test(`of two commits on ${which}, one made once the other has landed is refused, and the record holds the one that landed`, async () => {
    const { own, place } = await newRecord();
    for (const [version, text] of before.entries()) await commit(own, place, version - 1, text);
    const on = before.length - 1;
    let second;
    const first = await commit(own, place, on, 'landed first', { afterLanding: async () => { second = await commit(own, place, on, 'landed second'); } });
    assert.deepEqual([first, second], [true, false]);
    assert.deepEqual(await readOwnedRecord(place), { text: 'landed first', version: on + 1 });
  });
}

test('a read that meets a write moving the record on reads it again, and answers the version the write left', async () => {
  const { own, place } = await newRecord();
  await commit(own, place, -1, 'v0');
  let moved = false;
  const read = await readOwnedRecord(place, {
    afterListingThePlace: async () => {
      if (moved) return;
      moved = true;
      await commit(own, place, 0, 'v1');
    },
  });
  assert.equal(moved, true);
  assert.deepEqual(read, { text: 'v1', version: 1 });
});

/** The temporary folder a first commit stages its place in, as it stands while the writer waits to make the place. */
const stagedPlaceIn = async (own) => path.join(own.state, (await readdir(own.state)).find((name) => name.endsWith('.tmp')));

test("a first commit whose staged place is swept as a crashed write's, the writer stopped past the stale lease, is staged again and lands", async () => {
  const { own, place } = await newRecord();
  let swept = 0;
  const beforeMakingThePlace = async () => {
    if (swept > 0) return;
    swept += 1;
    await clearStaleTemporaries([own.state], now() + 2 * STALE_AFTER_MS, STALE_AFTER_MS);
  };
  assert.equal(await commit(own, place, -1, 'the first', { beforeMakingThePlace }), true);
  assert.equal(swept, 1);
  assert.deepEqual(await readOwnedRecord(place), { text: 'the first', version: 0 });
  assert.deepEqual((await readdir(own.state)).filter((name) => name.endsWith('.tmp')), [], 'no temporary is left behind');
});

test('a first commit whose staged place a sweep had emptied, but not yet removed, lands whole, and the next commit lands on it', async () => {
  const { own, place } = await newRecord();
  let emptied = 0;
  const beforeMakingThePlace = async () => {
    if (emptied > 0) return;
    emptied += 1;
    const staged = await stagedPlaceIn(own);
    for (const name of await readdir(staged)) await rm(path.join(staged, name), { recursive: true });
  };
  assert.equal(await commit(own, place, -1, 'the first', { beforeMakingThePlace }), true);
  assert.equal(emptied, 1);
  assert.deepEqual(await readOwnedRecord(place), { text: 'the first', version: 0 });
  assert.equal(await commit(own, place, 0, 'the next'), true);
  assert.deepEqual(await readOwnedRecord(place), { text: 'the next', version: 1 });
});

test('a first commit whose place another writer made, and landed its own first version in, while it waited to make the place is refused, and the record holds the other', async () => {
  const { own, place } = await newRecord();
  let other;
  const beforeMakingThePlace = async () => {
    if (other !== undefined) return;
    other = await commit(own, place, -1, 'the other');
  };
  assert.equal(await commit(own, place, -1, 'the waiting one', { beforeMakingThePlace }), false);
  assert.equal(other, true);
  assert.deepEqual(await readOwnedRecord(place), { text: 'the other', version: 0 });
});

test("a record the board's owner keeps in a board folder that is no member's commits and reads as a member's does, staging its writes in the folder it is given", async () => {
  const root = await newFolder();
  const staging = path.join(root, 'kept', '.staging');
  const writer = writerInBoard(root, staging);
  const place = path.join(root, 'kept', 'by', 'the-owner');
  assert.equal(await commitOwnedRecord(writer, place, -1, 'v0', now), true);
  let staged;
  assert.equal(await commitOwnedRecord(writer, place, 0, 'v1', now, { beforeLanding: async () => { staged = await readdir(staging); } }), true);
  assert.deepEqual(staged.map((name) => name.endsWith('.tmp')), [true], 'the write is staged in the folder given');
  assert.equal(await commitOwnedRecord(writer, place, 0, 'on a passed-over version', now), false);
  assert.deepEqual(await readOwnedRecord(place), { text: 'v1', version: 1 });
  assert.deepEqual(await readdir(staging), [], 'no temporary is left behind');
});

test("a board writer refuses a place inside a member's own folders, which only that member's writer makes", async () => {
  const root = await newFolder();
  const writer = writerInBoard(root, path.join(root, 'kept', '.staging'));
  const place = boardFolder(root).memberRecord(MemberId.parse('run/critic'));
  await assert.rejects(commitOwnedRecord(writer, place, -1, 'not the member', now), TypeError);
});
