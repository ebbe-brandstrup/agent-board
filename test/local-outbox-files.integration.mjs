import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, opendir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { ownFoldersOf } from '../src/local/board-folders.mjs';
import { MAX_OUTBOX_ENTRIES, MAX_SERVED_OUTBOX_ENTRIES, readOutbox, writeIntoOutbox } from '../src/local/outbox.mjs';
import { clearStaleTemporaries } from '../src/local/files.mjs';
import { MemberId } from '../src/member-id.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const member = MemberId.parse('run/builder');
const newOutbox = scratchFolders('board-outbox-');
const requestName = (index) => `${String(index).padStart(4, '0')}.json`;

/** A member's outbox in a fresh board folder, made and empty. */
async function boardsOutbox() {
  const own = await membersOwnFolders();
  await mkdir(own.outbox, { recursive: true });
  return { own, outbox: own.outbox };
}

/** The member's own folders in a fresh board folder whose grants name no user, made by nothing yet. */
async function membersOwnFolders() {
  return ownFoldersOf(boardFolder(path.join(await newOutbox(), 'board')), member);
}

/** An outbox holding `requests` request files. */
async function outboxHolding(requests) {
  const { outbox } = await boardsOutbox();
  for (let index = requests - 1; index >= 0; index -= 1) await writeFile(path.join(outbox, requestName(index)), '{}');
  return outbox;
}

test('an outbox that is not there is read as holding nothing', async () => {
  const { outbox } = await boardsOutbox();
  assert.deepEqual(await readOutbox(path.join(outbox, 'missing')), { names: [], overfull: false });
});

test('the entries of a real outbox reach the read with their kinds: a folder named as a request is not one', async () => {
  const { outbox } = await boardsOutbox();
  await writeFile(path.join(outbox, 'request.json'), '{}');
  await mkdir(path.join(outbox, 'folder.json'));
  assert.deepEqual(await readOutbox(outbox), { names: ['request.json'], overfull: false });
});

/** Writes a request of the builder's into `outbox`, answering `'placed'` or the code it was refused with. */
const written = (own, name, openFolder) => writeIntoOutbox(own, { name, text: `{"name":"${name}"}` }, { now: virtualClock().now, openFolder }).then(() => 'placed', (error) => error.code);

test('a request is written into an outbox holding fewer entries than the bound, and refused outbox-full, leaving nothing, once it holds that many', async () => {
  const { own, outbox } = await boardsOutbox();
  for (let index = 0; index < MAX_OUTBOX_ENTRIES - 1; index += 1) await writeFile(path.join(outbox, requestName(index)), '{}');
  assert.equal(await written(own, 'last.json'), 'placed');
  assert.equal(await readFile(path.join(outbox, 'last.json'), 'utf8'), '{"name":"last.json"}');
  const before = (await readdir(outbox)).sort();
  await assert.rejects(writeIntoOutbox(own, { name: 'past.json', text: '{}' }, { now: virtualClock().now }), (error) => error.code === 'outbox-full' && error.message.includes('run/builder'));
  assert.deepEqual((await readdir(outbox)).sort(), before);
});

test("a member's outbox and its folders are made for its first request", async () => {
  const own = await membersOwnFolders();
  assert.equal(await written(own, 'first.json'), 'placed');
  assert.deepEqual(await readdir(own.outbox), ['first.json']);
});

test('requests written at once never make an outbox hold more than the bound, even when each counts the outbox before any of them is placed', async () => {
  const { own, outbox } = await boardsOutbox();
  for (let index = 0; index < MAX_OUTBOX_ENTRIES - 4; index += 1) await writeFile(path.join(outbox, requestName(index)), '{}');
  const writers = 16;
  const openFolder = countsReleasedTogether(writers);
  const answers = await Promise.all(Array.from({ length: writers }, (_, index) => written(own, `at-once-${index}.json`, openFolder)));
  const entries = await readdir(outbox);
  assert.ok(entries.length <= MAX_OUTBOX_ENTRIES, `${entries.length} entries`);
  assert.deepEqual(entries.filter((name) => name.startsWith('.')), [], 'no temporary is left');
  assert.ok(answers.every((answer) => answer === 'placed' || answer === 'outbox-full'), JSON.stringify(answers));
  assert.equal(entries.length, MAX_OUTBOX_ENTRIES - 4 + answers.filter((answer) => answer === 'placed').length);
});

test('requests written at once into an outbox with room for each of them counted twice, under its temporary and under its name, are each placed', async () => {
  const { own, outbox } = await boardsOutbox();
  const writers = 8;
  const room = 2 * writers;
  for (let index = 0; index < MAX_OUTBOX_ENTRIES - room; index += 1) await writeFile(path.join(outbox, requestName(index)), '{}');
  const openFolder = countsReleasedTogether(writers);
  const answers = await Promise.all(Array.from({ length: writers }, (_, index) => written(own, `at-once-${index}.json`, openFolder)));
  assert.deepEqual(answers, Array.from({ length: writers }, () => 'placed'));
  assert.equal((await readdir(outbox)).length, MAX_OUTBOX_ENTRIES - room + writers);
});

/** Opens a folder only once `writers` callers have asked to, so that every count starts together. */
function countsReleasedTogether(writers) {
  let waiting = 0;
  let releaseAll;
  const allArrived = new Promise((resolve) => { releaseAll = resolve; });
  return async (folder) => {
    waiting += 1;
    if (waiting === writers) releaseAll();
    await allArrived;
    return opendir(folder);
  };
}

test("an outbox past the forwarder's bound is read no further than one entry past it", async () => {
  const outbox = await outboxHolding(MAX_SERVED_OUTBOX_ENTRIES + 50);
  let reads = 0;
  const openFolder = async (folder) => {
    const opened = await opendir(folder);
    return { read: async () => ((reads += 1), opened.read()), close: () => opened.close() };
  };
  assert.deepEqual(await readOutbox(outbox, { openFolder }), { names: [], overfull: true });
  assert.ok(reads <= MAX_SERVED_OUTBOX_ENTRIES + 1, `${reads} entries read`);
});

test("a request whose temporary file is swept as stale before it is renamed is written again, under a new one, and lands once", async () => {
  const { own, outbox } = await boardsOutbox();
  const clock = virtualClock();
  const STALE_AFTER_MS = 1000;
  let swept = false;
  const openFolder = async (folder) => {
    if (!swept) {
      swept = true;
      clock.advance(STALE_AFTER_MS + 1);
      await clearStaleTemporaries([outbox], clock.now(), STALE_AFTER_MS);
      assert.deepEqual(await readdir(outbox), [], 'the temporary is gone before the rename');
    }
    return opendir(folder);
  };
  await writeIntoOutbox(own, { name: 'slow.json', text: '{"name":"slow.json"}' }, { now: clock.now, openFolder });
  assert.equal(swept, true);
  assert.deepEqual(await readdir(outbox), ['slow.json']);
  assert.equal(await readFile(path.join(outbox, 'slow.json'), 'utf8'), '{"name":"slow.json"}');
});

test('a request written under a name the outbox already holds leaves the request there as it is, and answers its text', async () => {
  const { own, outbox } = await boardsOutbox();
  const clock = virtualClock();
  const write = (text) => writeIntoOutbox(own, { name: 'same.json', text }, { now: clock.now });
  assert.equal(await write('first'), undefined);
  assert.equal(await write('second'), 'first');
  assert.equal(await readFile(path.join(outbox, 'same.json'), 'utf8'), 'first');
  assert.deepEqual((await readdir(outbox)).filter((name) => name.endsWith('.tmp')), []);
});
