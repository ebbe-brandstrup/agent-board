import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf, writerInBoard, writerInOwnFolders } from '../src/local/board-folders.mjs';
import { clearStaleTemporaries } from '../src/local/files.mjs';
import { commitOwnedRecord, MAX_COMMIT_TRIES, readOwnedRecord, readWholeOwnedRecord, writeOnce } from '../src/local/owned-record.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { MemberId } from '../src/member-id.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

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

test('a commit on a version other commits have since passed over is refused and writes nothing, the first version as a later one', async () => {
  const { own, place } = await newRecord();
  for (const [version, text] of [[-1, 'v0'], [0, 'v1'], [1, 'v2'], [2, 'v3']]) assert.equal(await commit(own, place, version, text), true, text);
  for (const stale of [-1, 1]) assert.equal(await commit(own, place, stale, `on ${stale}`), false, `on ${stale}`);
  assert.deepEqual(await readOwnedRecord(place), { text: 'v3', version: 3 });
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

test("a read of a whole record answers it as readOwnedRecord does, and a place holding no whole version is refused with the error its reader gives", async () => {
  const { own, place } = await newRecord();
  const refusal = (what) => new BoardRefusal('bad-record', `refused: ${what}`);
  assert.deepEqual(await readWholeOwnedRecord(place, { damaged: refusal }), { text: undefined, version: -1 });
  await commit(own, place, -1, 'v0');
  assert.deepEqual(await readWholeOwnedRecord(place, { damaged: refusal }), { text: 'v0', version: 0 });
  const damaged = (await newRecord()).place;
  await mkdir(path.join(damaged, '3'), { recursive: true });
  await assert.rejects(readWholeOwnedRecord(damaged, { damaged: refusal }), (error) => error.code === 'bad-record' && error.message.startsWith(`refused: ${damaged} holds no whole version: `));
});

test("a place this process may not read is read as no record, saying what refused it, and refused only where its reader refuses an unreadable place", { skip: userInfo().uid === 0 && 'root reads every folder, whatever its mode' }, async () => {
  const { own, place } = await newRecord();
  await commit(own, place, -1, 'v0');
  await chmod(place, 0o000);
  try {
    const read = await readOwnedRecord(place);
    assert.deepEqual([read.text, read.version, read.unreadable?.startsWith('EACCES')], [undefined, -1, true], JSON.stringify(read));
    assert.deepEqual(await readWholeOwnedRecord(place, { damaged: () => new Error('not damaged') }), { text: undefined, version: -1 });
    const refusal = (what) => new BoardRefusal('bad-record', `refused: ${what}`);
    await assert.rejects(readWholeOwnedRecord(place, { damaged: refusal, unreadable: refusal }), (error) => error.code === 'bad-record' && error.message.startsWith(`refused: ${place} cannot be read by this process: EACCES`));
  } finally {
    await chmod(place, 0o755);
  }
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

test("a first commit whose place's folder is removed before each try to make the place is refused bad-record after a bounded number of tries, rather than trying for ever", async () => {
  const { own, place } = await newRecord();
  let tries = 0;
  const beforeMakingThePlace = async () => {
    tries += 1;
    await rm(path.dirname(place), { recursive: true, force: true });
  };
  await assert.rejects(commit(own, place, -1, 'never made', { beforeMakingThePlace }), (error) => error instanceof BoardRefusal && error.code === 'bad-record');
  assert.ok(tries > 1 && tries <= MAX_COMMIT_TRIES, `tried ${tries} times`);
});

test("a first commit whose place's folder is removed before each try but its last makes the place on that try, and lands", async () => {
  const { own, place } = await newRecord();
  let tries = 0;
  const beforeMakingThePlace = async () => {
    tries += 1;
    if (tries < MAX_COMMIT_TRIES) await rm(path.dirname(place), { recursive: true, force: true });
  };
  assert.equal(await commit(own, place, -1, 'made on the last try', { beforeMakingThePlace }), true);
  assert.deepEqual([tries, await readOwnedRecord(place)], [MAX_COMMIT_TRIES, { text: 'made on the last try', version: 0 }]);
});

test("a first commit whose place's folder is removed once, while its stage in another folder is kept, makes the folder again and lands", async () => {
  const root = await newFolder();
  const writer = writerInBoard(root, path.join(root, 'views', '.staging'));
  const place = path.join(root, 'views', 'members', 'a-page');
  let tries = 0;
  const beforeMakingThePlace = async () => {
    tries += 1;
    if (tries === 1) await rm(path.dirname(place), { recursive: true });
  };
  assert.equal(await commitOwnedRecord(writer, place, -1, 'the first', now, { beforeMakingThePlace }), true);
  assert.deepEqual([tries, await readOwnedRecord(place)], [2, { text: 'the first', version: 0 }]);
});

test('a commit whose temporary is removed before each try to land it is refused bad-record after a bounded number of tries, rather than trying for ever', async () => {
  const { own, place } = await newRecord();
  await commit(own, place, -1, 'v0');
  let tries = 0;
  const beforeLanding = async () => {
    tries += 1;
    for (const name of (await readdir(own.state)).filter((each) => each.endsWith('.tmp'))) await rm(path.join(own.state, name), { recursive: true, force: true });
  };
  await assert.rejects(commit(own, place, 0, 'never landed', { beforeLanding }), (error) => error instanceof BoardRefusal && error.code === 'bad-record');
  assert.ok(tries > 1 && tries <= MAX_COMMIT_TRIES, `tried ${tries} times`);
  assert.deepEqual(await readOwnedRecord(place), { text: 'v0', version: 0 });
});

/** A board writer staging in a fresh board folder, and a file in a folder of that board no write has made. */
const newOnceWritten = async () => {
  const root = await newFolder();
  const staging = path.join(root, 'views', '.staging');
  return { writer: writerInBoard(root, staging), staging, file: path.join(root, 'views', 'commits', '1') };
};

test('a file written once keeps its first text, and a second write of it answers that it found the file there', async () => {
  const { writer, staging, file } = await newOnceWritten();
  assert.equal(await writeOnce(writer, file, 'first', now), true);
  assert.equal(await writeOnce(writer, file, 'second', now), false);
  assert.equal(await readFile(file, 'utf8'), 'first');
  assert.deepEqual(await readdir(staging), []);
});

test('a write once whose temporary is removed before each try to link it is refused bad-record after a bounded number of tries, writing no file', async () => {
  const { writer, staging, file } = await newOnceWritten();
  let tries = 0;
  const beforeLinking = async () => {
    tries += 1;
    for (const name of await readdir(staging)) await rm(path.join(staging, name), { force: true });
  };
  await assert.rejects(writeOnce(writer, file, 'never linked', now, { beforeLinking }), (error) => error instanceof BoardRefusal && error.code === 'bad-record');
  assert.ok(tries > 1 && tries <= MAX_COMMIT_TRIES, `tried ${tries} times`);
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
});

test('a record a writer commits, and a file it writes once, are readable by every user whatever the umask of the process writing them', async () => {
  const { own, place } = await newRecord();
  const { writer, file } = await newOnceWritten();
  const umask = process.umask(0o077);
  try {
    await commit(own, place, -1, 'v0');
    await writeOnce(writer, file, 'once', now);
  } finally {
    process.umask(umask);
  }
  const versionFile = path.join(place, (await readdir(place))[0], (await readdir(path.join(place, (await readdir(place))[0])))[0]);
  assert.deepEqual([(await stat(versionFile)).mode & 0o777, (await stat(file)).mode & 0o777], [0o644, 0o644]);
});

test('a first commit syncs the folder holding its place, its place and the version folder it lands in, and a later commit the version folder it lands in', async () => {
  const own = await ownFoldersOf(boardFolder(await newFolder()), MemberId.parse('run/critic'));
  const synced = [];
  const writer = writerInOwnFolders(own, { syncFolder: async (folder) => synced.push(folder) });
  await commitOwnedRecord(writer, own.memberRecord, -1, 'v0', now);
  assert.deepEqual([own.state, own.memberRecord, path.join(own.memberRecord, '-1')].filter((each) => !synced.includes(each)), []);
  synced.length = 0;
  await commitOwnedRecord(writer, own.memberRecord, 0, 'v1', now);
  assert.ok(synced.includes(path.join(own.memberRecord, '0')), JSON.stringify(synced));
});

test('a file written once syncs the folder it is linked into', async () => {
  const root = await newFolder();
  const synced = [];
  const writer = writerInBoard(root, path.join(root, 'views', '.staging'), { syncFolder: async (folder) => synced.push(folder) });
  await writeOnce(writer, path.join(root, 'views', 'commits', '1'), 'once', now);
  assert.ok(synced.includes(path.join(root, 'views', 'commits')), JSON.stringify(synced));
});
