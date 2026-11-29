import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isHandedTo, messagesHandedOver, recordHandOver, removeHandOversOfRead, startRun } from '../src/local/hand-overs.mjs';
import { BoardId } from '../src/ids.mjs';
import { SessionId } from '../src/session-id.mjs';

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
    const results = await Promise.allSettled([removeHandOversOfRead(where.folder, [id.toString()]), ...records, removeHandOversOfRead(where.folder, [id.toString()])]);
    failures.push(...results.filter(({ status }) => status === 'rejected').map(({ reason }) => `${reason?.code} ${reason?.syscall}`));
  }
  assert.deepEqual(failures, []);
});

test("removing a message's records removes every session's record of it and no other message's", async (t) => {
  const where = await scratchHandOvers(t);
  const [read, unread] = [BoardId.fresh(), BoardId.fresh()];
  const sessions = [SessionId.parse('one'), SessionId.parse('two')];
  for (const id of [read, unread]) for (const session of sessions) await recordHandOver(where, session, id);
  await removeHandOversOfRead(where.folder, [read.toString()]);
  for (const session of sessions) {
    assert.deepEqual([await isHandedTo(where.folder, session, read), await isHandedTo(where.folder, session, unread)], [false, true]);
  }
});

test('a name in the folder that is not a regular file named by a message and a session is not a record, and nothing removes it', async (t) => {
  const where = await scratchHandOvers(t);
  const [id, session] = [BoardId.fresh(), SessionId.parse('one')];
  await recordHandOver(where, session, id);
  const strays = ['.DS_Store', 'notes.txt', 'a.b.c', `${BoardId.fresh()}.with space`];
  for (const name of strays) await writeFile(path.join(where.folder, name), '');
  await mkdir(path.join(where.folder, `${BoardId.fresh()}.folder`));
  assert.deepEqual(await messagesHandedOver(where.folder), [id.toString()]);
  await startRun(where.folder, session);
  await removeHandOversOfRead(where.folder, [id.toString()]);
  assert.equal((await readdir(where.folder)).length, strays.length + 1);
});
