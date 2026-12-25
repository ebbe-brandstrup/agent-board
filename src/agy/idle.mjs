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
 * @param {{ conversationId: string, artifactDirectoryPath: string }} event
 * @returns {() => Promise<{ idleAt: number }[]>} `idleEntries` at each call; none where the list is not there, or agy holds it at that moment
 */
export function agyIdleness({ conversationId, artifactDirectoryPath }) {
  const file = path.join(path.dirname(path.dirname(String(artifactDirectoryPath))), 'conversation_summaries.db');
  return async () => {
    const { DatabaseSync } = await loadSqlite();
    let list;
    try {
      list = new DatabaseSync(file, { readOnly: true });
      return idleEntries(list.prepare('SELECT status, step_count FROM conversation_summaries WHERE conversation_id = ?').get(conversationId));
    } catch (error) {
      if (error.code !== 'ERR_SQLITE_ERROR') throw error;
      return [];
    } finally {
      list?.close();
    }
  };
}
