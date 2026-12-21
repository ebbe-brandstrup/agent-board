import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { takeMembersFile } from '../src/local/files.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const owner = process.getuid();
const expected = { owner, maxBytes: 1024, body: true };
const newFolder = scratchFolders('board-members-file-');
const untaken = (taken) => typeof taken?.unreadable === 'string' && taken.text === undefined;

test("a regular file its folder's owner owns is taken, with its text where wanted", async () => {
  const file = path.join(await newFolder(), 'request.json');
  await writeFile(file, '{"kind":"read"}');
  assert.deepEqual(await takeMembersFile(file, expected), { text: '{"kind":"read"}' });
  assert.deepEqual(await takeMembersFile(file, { ...expected, body: false }), {});
  assert.equal(await takeMembersFile(path.join(path.dirname(file), 'gone.json'), expected), undefined);
});

test('a symbolic link is not followed, even to a file of the same owner', async () => {
  const folder = await newFolder();
  await writeFile(path.join(folder, 'target.json'), '{"kind":"read"}');
  await symlink(path.join(folder, 'target.json'), path.join(folder, 'request.json'));
  assert.ok(untaken(await takeMembersFile(path.join(folder, 'request.json'), expected)));
});

test("a file owned by another user than its folder's owner is not taken", async () => {
  const file = path.join(await newFolder(), 'request.json');
  await writeFile(file, '{"kind":"read"}');
  const taken = await takeMembersFile(file, { ...expected, owner: owner + 1 });
  assert.ok(untaken(taken));
  assert.match(taken.unreadable, /owned by another user/);
});

test('a folder or a named pipe in a file\'s place is not taken, and is not waited on', async () => {
  const folder = await newFolder();
  await mkdir(path.join(folder, 'folder.json'));
  execFileSync('mkfifo', [path.join(folder, 'pipe.json')]);
  for (const name of ['folder.json', 'pipe.json']) {
    const taken = await takeMembersFile(path.join(folder, name), expected);
    assert.ok(untaken(taken), name);
    assert.match(taken.unreadable, /regular file/, name);
  }
});

test('a file larger than any request is not taken', async () => {
  const file = path.join(await newFolder(), 'request.json');
  await writeFile(file, 'x'.repeat(1025));
  assert.ok(untaken(await takeMembersFile(file, expected)));
});
