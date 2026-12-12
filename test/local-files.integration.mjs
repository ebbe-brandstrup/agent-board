import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { clearStaleTemporaries, writeAtomically } from '../src/local/files.mjs';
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
