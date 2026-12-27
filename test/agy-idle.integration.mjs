import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { agyIdleness } from '../src/agy/idle.mjs';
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
  agys.exec("INSERT INTO conversation_summaries VALUES ('the-conversation', 'CASCADE_RUN_STATUS_IDLE', 7)");
  for (const suffix of ['', '-wal']) await copyFile(path.join(live, `${LIST}${suffix}`), path.join(data, `${LIST}${suffix}`));
  agys.close();
  await mkdir(path.join(data, 'brain'));
  await chmod(data, 0o555);
  return data;
}

test("agy's list is read, its newest rows included, with nothing written in agy's data folder", async () => {
  const data = await dataFolderOfARunningAgy();
  try {
    const look = agyIdleness({ conversationId: 'the-conversation', artifactDirectoryPath: path.join(data, 'brain', 'the-conversation') });
    assert.deepEqual(await look(), [{ idleAt: 7 }]);
  } finally {
    await chmod(data, 0o755);
  }
});
