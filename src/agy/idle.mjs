import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSqlite } from '../local/sqlite.mjs';

/** What agy's own list of its conversations says of one that no turn goes on in. */
const IDLE = 'CASCADE_RUN_STATUS_IDLE';

/**
 * What agy's list of its conversations says of whether one is idle, as `agyTurns` takes it.
 *
 * agy lists a conversation as not fully idle while a command of it still runs in the background, as the board's receiver
 * does between turns, so that says nothing of a turn. The number of steps listed is the one at agy's last
 * write there, so a turn begun since holds more.
 *
 * @param {{ status: string, step_count: number } | undefined} listed the conversation's row; undefined where the list has none
 * @returns {{ idleAt: number }[]} one entry where agy is idle there: with how many steps in the conversation
 */
export function idleEntries(listed) {
  return listed?.status === IDLE ? [{ idleAt: listed.step_count }] : [];
}

/**
 * Looks at whether agy is idle in a hook event's conversation. agy's transcript says no turn's end, and its list of
 * conversations, a database in its data folder, is the one place that does.
 *
 * The board never opens that database, only a copy of its bytes. Opening it, even to read, takes part in the memory agy
 * maps through the file beside it, and agy 1.6.4 was seen to end by SIGBUS in such a file while others opened its list.
 *
 * @param {{ conversationId: string, artifactDirectoryPath: string }} event
 * @returns {() => Promise<{ idleAt: number }[]>} `idleEntries` at each call; none where the list is not there, or its copy
 *   cannot be read, as one taken while agy wrote
 */
export function agyIdleness({ conversationId, artifactDirectoryPath }) {
  const file = path.join(path.dirname(path.dirname(String(artifactDirectoryPath))), 'conversation_summaries.db');
  return () => withCopyOf(file, (copy) => idleEntries(listedIn(copy, conversationId)));
}

/** Runs `read` on a copy of the database `file` in a folder of its own, removed after; no entries where there is no database, or `read` finds none it can read. */
async function withCopyOf(file, read) {
  const { DatabaseSync } = await loadSqlite();
  const folder = await mkdtemp(path.join(tmpdir(), 'board-agy-list-'));
  const copy = path.join(folder, path.basename(file));
  try {
    await copyDatabase(file, copy);
    const list = new DatabaseSync(copy);
    try {
      return read(list);
    } finally {
      list.close();
    }
  } catch (error) {
    if (error.code !== 'ERR_SQLITE_ERROR' && error.code !== 'ENOENT') throw error;
    return [];
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Copies the database's write-ahead log, where there is one, and then the database. agy moves rows from the log into the
 * database, so in this order a row moved between the two copies is in both, where the other order would lose it.
 */
async function copyDatabase(file, copy) {
  await copyFile(`${file}-wal`, `${copy}-wal`).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  await copyFile(file, copy);
}

const listedIn = (list, conversationId) => list.prepare('SELECT status, step_count FROM conversation_summaries WHERE conversation_id = ?').get(conversationId);
