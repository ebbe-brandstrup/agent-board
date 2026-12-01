import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handOverRecords, isHandedTo, recordHandOver, removeRecordsOfRead, startRun } from '../src/local/hand-overs.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { BoardId } from '../src/ids.mjs';
import { SessionId } from '../src/session-id.mjs';

const removeRecordsOf = async (folder, read) => removeRecordsOfRead(folder, await handOverRecords(folder), read);

async function scratchHandOvers(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'hand-overs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, folder: path.join(root, 'hand-overs') };
}

test("recording hand-overs of a message while its records are removed never fails, on either side", async (t) => {
  const where = await scratchHandOvers(t);
  const id = BoardId.fresh();
  const failures = [];
  for (let round = 0; round < 600; round += 1) {
    const records = Array.from({ length: 20 }, (_, n) => recordHandOver(where, SessionId.parse(`s-${round}-${n}`), id));
    const results = await Promise.allSettled([removeRecordsOf(where.folder, [id.toString()]), ...records, removeRecordsOf(where.folder, [id.toString()])]);
    failures.push(...results.filter(({ status }) => status === 'rejected').map(({ reason }) => `${reason?.code} ${reason?.syscall}`));
  }
  assert.deepEqual(failures, []);
});

test("removing a message's records removes every session's record of it and no other message's", async (t) => {
  const where = await scratchHandOvers(t);
  const [read, unread] = [BoardId.fresh(), BoardId.fresh()];
  const sessions = [SessionId.parse('one'), SessionId.parse('two')];
  for (const id of [read, unread]) for (const session of sessions) await recordHandOver(where, session, id);
  await removeRecordsOf(where.folder, [read.toString()]);
  for (const session of sessions) {
    assert.deepEqual([await isHandedTo(where.folder, session, read), await isHandedTo(where.folder, session, unread)], [false, true]);
  }
});

test('a name in the folder that is not a message id and a session id joined is not a record, and nothing removes it', async (t) => {
  const where = await scratchHandOvers(t);
  const [id, session] = [BoardId.fresh(), SessionId.parse('one')];
  await recordHandOver(where, session, id);
  const strays = ['.DS_Store', 'notes.txt', 'a.b.c', `${BoardId.fresh()}.with space`];
  for (const name of strays) await writeFile(path.join(where.folder, name), '');
  assert.deepEqual((await handOverRecords(where.folder)).map(({ message }) => message), [id.toString()]);
  await startRun(where.folder, session);
  await removeRecordsOf(where.folder, [id.toString()]);
  assert.deepEqual((await readdir(where.folder)).sort(), [...strays].sort());
});

test('whatever sits at a record\'s name is the record: a folder or a link there counts as handed, is listed, and goes with a new run or its message\'s read', async (t) => {
  const where = await scratchHandOvers(t);
  const session = SessionId.parse('one');
  const [asFolder, asLink] = [BoardId.fresh(), BoardId.fresh()];
  await recordHandOver(where, session, BoardId.fresh());
  await mkdir(path.join(where.folder, `${asFolder}.${session}`));
  await symlink('/nowhere', path.join(where.folder, `${asLink}.${session}`));
  assert.deepEqual([await isHandedTo(where.folder, session, asFolder), await isHandedTo(where.folder, session, asLink)], [true, true]);
  assert.deepEqual((await handOverRecords(where.folder)).map(({ message }) => message).filter((message) => [asFolder, asLink].map(String).includes(message)).sort(), [asFolder, asLink].map(String).sort());
  await removeRecordsOf(where.folder, [asFolder.toString()]);
  assert.equal(await isHandedTo(where.folder, session, asFolder), false);
  await startRun(where.folder, session);
  assert.deepEqual(await readdir(where.folder), []);
});

test('a member whose hand-overs is a file and not a folder is refused as bad-record by every hand-over operation', async (t) => {
  const where = await scratchHandOvers(t);
  await writeFile(where.folder, 'not a folder');
  const [id, session] = [BoardId.fresh(), SessionId.parse('one')];
  const refused = (error) => error instanceof BoardRefusal && error.code === 'bad-record';
  await assert.rejects(recordHandOver(where, session, id), refused);
  await assert.rejects(isHandedTo(where.folder, session, id), refused);
  await assert.rejects(handOverRecords(where.folder), refused);
  await assert.rejects(startRun(where.folder, session), refused);
});
