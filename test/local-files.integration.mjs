import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { clearStaleTemporaries, temporaryNameFor, writeAtomically } from '../src/local/files.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newFolder = scratchFolders('board-files-');

test('a file whose temporary is swept as stale before it is renamed is written again, under a new one, and lands once', async () => {
  const folder = await newFolder();
  const clock = virtualClock();
  const STALE_AFTER_MS = 1000;
  let swept = false;
  const beforeRename = async () => {
    if (swept) return;
    swept = true;
    clock.advance(STALE_AFTER_MS + 1);
    await clearStaleTemporaries([folder], clock.now(), STALE_AFTER_MS);
    assert.deepEqual(await readdir(folder), [], 'the temporary is gone before the rename');
  };
  await writeAtomically(path.join(folder, 'state.json'), '{"state":1}', clock.now, { beforeRename });
  assert.equal(swept, true);
  assert.deepEqual(await readdir(folder), ['state.json']);
  assert.equal(await readFile(path.join(folder, 'state.json'), 'utf8'), '{"state":1}');
});

test('a file is written whole where nothing sweeps its temporary, leaving no temporary behind', async () => {
  const folder = await newFolder();
  await writeAtomically(path.join(folder, 'state.json'), 'text', virtualClock().now);
  assert.deepEqual(await readdir(folder), ['state.json']);
});

test("a stale temporary folder, as a record's first commit stages it, is swept with what it holds", async () => {
  const folder = await newFolder();
  const staged = path.join(folder, temporaryNameFor('member', 1000));
  await mkdir(path.join(staged, '0'), { recursive: true });
  await writeFile(path.join(staged, '0', '0.json'), 'staged');
  await clearStaleTemporaries([folder], 1000 + 61_000, 60_000);
  assert.deepEqual(await readdir(folder), []);
});
