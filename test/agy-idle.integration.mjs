import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { access, chmod, copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { attachedReceiverIn, parseAttachedReceiver } from '../src/agy/attached-receiver.mjs';
import { agyAttached, agyIdleness, agySays } from '../src/agy/idle.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const { DatabaseSync } = await loadSqlite();
const newScratch = scratchFolders('board-agy-idle-');
const LIST = 'conversation_summaries.db';

/** A data folder that can be read and not written, holding agy's list as a running agy leaves it: its rows in the write-ahead log alone. */
async function dataFolderOfARunningAgy() {
  const [live, data] = [await newScratch(), await newScratch()];
  const agys = new DatabaseSync(path.join(live, LIST));
  agys.exec('PRAGMA journal_mode = WAL; CREATE TABLE conversation_summaries (conversation_id TEXT, status TEXT, step_count INTEGER)');
  const conversations = { 'the-conversation': 'CASCADE_RUN_STATUS_IDLE', 'in-a-turn': 'CASCADE_RUN_STATUS_RUNNING', 'otherwise': 'CASCADE_RUN_STATUS_UNSPECIFIED' };
  const listed = agys.prepare('INSERT INTO conversation_summaries VALUES (?, ?, 7)');
  for (const [conversation, status] of Object.entries(conversations)) listed.run(conversation, status);
  for (const suffix of ['', '-wal']) await copyFile(path.join(live, `${LIST}${suffix}`), path.join(data, `${LIST}${suffix}`));
  agys.close();
  for (const conversation of [...Object.keys(conversations), 'a-side-question']) await mkdir(path.join(data, 'brain', conversation), { recursive: true });
  await chmod(data, 0o555);
  return data;
}

/** Runs `check` on that folder, which is removable after. */
async function inADataFolder(check) {
  const data = await dataFolderOfARunningAgy();
  try {
    await check(data);
  } finally {
    await chmod(data, 0o755);
  }
}

test("agy's list is read, its newest rows included, with nothing written in agy's data folder", () => inADataFolder(async (data) => {
  const look = agyIdleness({ conversationId: 'the-conversation', artifactDirectoryPath: path.join(data, 'brain', 'the-conversation') });
  assert.deepEqual(await look(), [{ idleAt: 7 }]);
}));

test("agy says a conversation is gone where it keeps no folder of it, and by its list whether a turn runs in one, asked only where that is of use, and says nothing of one its list does not hold or names another status of", () => inADataFolder(async (data) => {
  const saidOf = async (ofItsTurn, says) => Promise.all(['the-conversation', 'in-a-turn', 'otherwise', 'a-side-question', 'dismissed'].map((session) => says({ session, ofItsTurn })));
  const says = agySays({ dataFolder: data, own: 'the-conversation' });
  assert.deepEqual(await saidOf(true, says), ['idle', 'running', undefined, undefined, 'gone']);
  assert.deepEqual(await saidOf(false, says), [undefined, undefined, undefined, undefined, 'gone']);
}));

test('agy says nothing where the environment names no data folder, or one that keeps no folder of the asking conversation either', () => inADataFolder(async (data) => {
  for (const given of [{ own: 'the-conversation' }, { dataFolder: data, own: 'kept-elsewhere' }]) assert.equal(await agySays(given)({ session: 'dismissed', ofItsTurn: true }), undefined);
}));

test('ATTACH5 agyAttached writes atomically when brain/<own> exists, overwrites cleanly leaving no temp file, skips when absent or unset, fails open on read-only brain/<own>, and rejects invalid BoardId', async () => {
  const data = await newScratch();
  const [first, second] = ['01JDQ0000000000000000R0001', '01JDQ0000000000000000R0002'].map((id) => BoardId.parse(id));
  const own = 'the-conversation';
  const conversationDir = path.join(data, 'brain', own);
  await mkdir(conversationDir, { recursive: true });
  const record = agyAttached({ dataFolder: data, own });
  const file = attachedReceiverIn(data, own);

  await record(first);
  assert.equal(parseAttachedReceiver(await readFile(file, 'utf8')), first.toString());
  assert.deepEqual(await readdir(path.dirname(file)), ['agent-board-attached-receiver.json']);

  await record(second);
  assert.equal(parseAttachedReceiver(await readFile(file, 'utf8')), second.toString());
  assert.deepEqual(await readdir(path.dirname(file)), ['agent-board-attached-receiver.json']);

  // Absent brain/<own> and unset dataFolder write nothing and create no folder.
  await agyAttached({ dataFolder: data, own: 'missing-conversation' })(first);
  await agyAttached({ dataFolder: undefined, own })(first);
  await assert.rejects(access(path.join(data, 'brain', 'missing-conversation')), { code: 'ENOENT' });

  // Read-only brain/<own> fails open without throwing.
  const readOnly = path.join(data, 'brain', 'read-only');
  await mkdir(readOnly, { recursive: true });
  await chmod(readOnly, 0o555);
  try {
    await agyAttached({ dataFolder: data, own: 'read-only' })(first);
    await assert.rejects(access(attachedReceiverIn(data, 'read-only')), { code: 'ENOENT' });
  } finally {
    await chmod(readOnly, 0o755);
  }

  // Invalid BoardId rejects loudly outside the fail-open filesystem catch.
  await assert.rejects(record('not-a-ulid'), (error) => error instanceof BoardRefusal);
});
