import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { MEMBERS } from './support/values/members.mjs';

const { builder, critic } = MEMBERS;
const newScratch = scratchFolders('board-attach-');

/** A board whose critic has a folder for files, which it sees under another path than its senders, and a file to send. */
async function boardWithAFolder(t) {
  const folder = await newScratch();
  const [at, seen, file] = ['files', 'as-seen', 'plan.md'].map((name) => path.join(folder, name));
  await mkdir(at);
  await symlink(at, seen);
  await writeFile(file, 'the plan', { mode: 0o600 });
  const board = await newLocalBoard();
  t.after(() => board.close());
  const grant = (files) => board.grant({ members: { [builder]: { address: [critic] }, [critic]: { read: [builder], files } } });
  await grant({ at, seen });
  await board.start();
  const post = (...more) => board.run(['post', '--from', builder, '--to', critic, ...more, 'see the plan']);
  const posts = async () => (await board.run(['posts', '--as', critic, '--from', builder])).value.posts;
  return { board, folder, at, seen, file, grant, post, posts };
}

test("A47: a file attached for a member whose entry maps two paths is read by the path the post names, by any user the folder lets in", async (t) => {
  const { seen, file, post, posts } = await boardWithAFolder(t);
  const posted = await post('--attach', file);
  assert.equal(posted.status, 0, JSON.stringify(posted.value));
  const [{ attachments }] = await posts();
  assert.deepEqual(attachments, [path.join(seen, posted.value.id, 'plan.md')]);
  assert.equal(await readFile(attachments[0], 'utf8'), 'the plan');
  assert.deepEqual([(await stat(attachments[0])).mode & 0o777, (await stat(path.dirname(attachments[0]))).mode & 0o777], [0o644, 0o755]);
});

test('A47: files for a member whose folder is not there are refused no-attachments, and so is a file that is not one, with nothing posted', async (t) => {
  const { folder, file, grant, at, post, posts } = await boardWithAFolder(t);
  assert.deepEqual([(await post('--attach', file, '--attach', path.join(folder, 'missing.md'))).value.refused, (await post('--attach', folder)).value.refused], ['bad-invocation', 'bad-invocation']);
  assert.deepEqual(await readdir(at), []);
  await grant({ at: path.join(folder, 'elsewhere') });
  const refused = await post('--attach', file);
  assert.deepEqual([refused.status, refused.value.refused], [1, 'no-attachments']);
  assert.deepEqual(await posts(), []);
});

test('posting again under one id copies to the same place and is the same post, and a file changed since is refused id-reused, the first left as it was', async (t) => {
  const { at, file, post, posts } = await boardWithAFolder(t);
  const id = '01JDQ0000000000000000000P1';
  for (const again of [await post('--id', id, '--attach', file), await post('--id', id, '--attach', file)]) assert.deepEqual([again.status, again.value.id], [0, id]);
  await writeFile(file, 'another plan');
  assert.equal((await post('--id', id, '--attach', file)).value.refused, 'id-reused');
  assert.deepEqual(await readdir(path.join(at, id)), ['plan.md']);
  assert.equal(await readFile(path.join(at, id, 'plan.md'), 'utf8'), 'the plan');
  assert.equal((await posts()).length, 1);
});
