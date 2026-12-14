import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { link, mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { takeMembersFile } from '../src/local/files.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

/** A file another operating-system user owns, which this user may read. */
const OTHERS_FILE = '/private/etc/shells';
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

test('a hard link to a file another user owns is not taken', async (context) => {
  const file = path.join(await newFolder(), 'request.json');
  const linked = await link(OTHERS_FILE, file).then(() => true, () => false);
  if (!linked || (await stat(OTHERS_FILE)).uid === owner) return context.skip(`${OTHERS_FILE} cannot be hard-linked here, or this user owns it`);
  const taken = await takeMembersFile(file, expected);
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
