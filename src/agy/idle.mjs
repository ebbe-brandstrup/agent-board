import { access, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSqlite } from '../local/sqlite.mjs';
import { attachedReceiverIn, serialiseAttachedReceiver } from './attached-receiver.mjs';

/** What agy's own list of its conversations says of one that no turn goes on in. */
const IDLE = 'CASCADE_RUN_STATUS_IDLE';
/** What the board takes agy's list to say of a conversation; any other status says nothing. */
const SAYS = Object.freeze({ [IDLE]: 'idle', CASCADE_RUN_STATUS_RUNNING: 'running' });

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
  const dataFolder = path.dirname(path.dirname(String(artifactDirectoryPath)));
  return async () => idleEntries(await listed(dataFolder, conversationId));
}

/**
 * What agy says of a conversation of the process a receiver runs in, as `receiverWalk` asks it (`ASKS.says`).
 *
 * agy keeps a folder for each conversation, one a `/btw` asked its question in included, from before its first hook until
 * it is dismissed or deleted. Its list says whether a turn runs, and holds no conversation of a `/btw`.
 *
 * @param {{ dataFolder?: string, own: string }} given agy's data folder, which it names in the environment of each command its
 *   agent runs, and the receiver's own conversation: where that has no folder there either, agy keeps them elsewhere and
 *   says nothing here
 * @returns {(asked: { session: string, ofItsTurn: boolean }) => Promise<'gone' | 'running' | 'idle' | undefined>}
 */
export function agySays({ dataFolder, own }) {
  const isKept = (conversation) => access(path.join(dataFolder, 'brain', conversation)).then(() => true, (error) => error.code !== 'ENOENT');
  return async ({ session, ofItsTurn }) => {
    if (dataFolder === undefined) return undefined;
    if (!(await isKept(session))) return await isKept(own) ? 'gone' : undefined;
    return ofItsTurn ? SAYS[(await listed(dataFolder, session))?.status] : undefined;
  };
}

/**
 * Records that a receiver of conversation `own` has attached, atomically in that conversation's own
 * scratch folder (`attachedReceiverIn`), where no other conversation writes. Validates `receiver`
 * before any filesystem I/O so invalid ids fail loudly; skips quietly where `dataFolder` is unset
 * or `<dataFolder>/brain/<own>` does not exist, and fails open on filesystem errors so a scratch
 * file never crashes a running receiver.
 *
 * @param {{ dataFolder?: string, own: string }} given
 * @returns {(receiver: import('../ids.mjs').BoardId | string) => Promise<void>}
 */
export function agyAttached({ dataFolder, own }) {
  return async (receiver) => {
    const text = serialiseAttachedReceiver(receiver);
    if (dataFolder === undefined) return;
    const conversationDir = path.join(dataFolder, 'brain', own);
    const file = attachedReceiverIn(dataFolder, own);
    const temp = `${file}.${receiver}.tmp`;
    try {
      await access(conversationDir);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(temp, text);
      await rename(temp, file);
    } catch {
      await rm(temp, { force: true }).catch(() => {});
    }
  };
}

/** The conversation's row in agy's list, read from a copy; undefined where there is none, or no list it can read. */
function listed(dataFolder, conversationId) {
  return withCopyOf(path.join(dataFolder, 'conversation_summaries.db'), (list) => list.prepare('SELECT status, step_count FROM conversation_summaries WHERE conversation_id = ?').get(conversationId));
}

/** Runs `read` on a copy of the database `file` in a folder of its own, removed after; undefined where there is no database, or `read` finds none it can read. */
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
    return undefined;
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
