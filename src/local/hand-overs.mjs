import { lstat, open, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { BoardId } from '../ids.mjs';
import { SessionId } from '../session-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { makeBoardFolder } from './files.mjs';

/**
 * A member's record of what its receivers handed to the current run of each of its sessions, in a
 * folder of the member's state that only the member writes and nothing removes: one empty file per
 * hand-over, named by the message's id and the session's id joined by a `.`, which neither id
 * contains. A file is made once, exclusively, so of receivers recording the same hand-over at once
 * exactly one makes it, and nothing rewrites it.
 *
 * A record is its name: whatever sits at a message's and a session's name, of any kind, is that
 * hand-over, to every operation here, and its removal removes whatever is there. A name of any other
 * form is not a record and is passed over and left.
 *
 * What a receiver reads to learn whether its session was handed a message is that one name,
 * whatever other sessions were handed, so a receiver's cost follows the member's unread messages,
 * never the number of sessions or their records.
 *
 * Records are removed one name at a time, never with the folder that holds them, so a record made
 * while others are removed is made whole or not at all. A message's records are removed once the
 * board's record holds its read, which is never undone, so a record made while they are removed can
 * only be left behind as one of a message already read, which no receiver asks about; they are
 * removed when a receiver arms rather than by the read itself. `startRun` removes a session's records
 * whenever a new run of it starts, and a record made while it does may survive into the new run.
 *
 * Every operation refuses `bad-record` where the hand-overs folder, or a folder above it, is not a folder.
 */

/**
 * @param {{ root: string, folder: string }} where the board folder, and the member's hand-overs folder in it
 * @param {import('../session-id.mjs').SessionId} session
 * @param {import('../ids.mjs').BoardId} id the message
 * @returns {Promise<boolean>} true where this call recorded the hand-over, false where it was recorded already
 */
export async function recordHandOver({ root, folder }, session, id) {
  return inFolder(folder, async () => {
    await makeBoardFolder(root, folder);
    try {
      await (await open(recordOf(folder, session, id), 'wx')).close();
      return true;
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      throw error;
    }
  });
}

/**
 * @param {string} folder the member's hand-overs folder
 * @param {import('../session-id.mjs').SessionId} session
 * @param {import('../ids.mjs').BoardId} id the message
 * @returns {Promise<boolean>} whether the message was handed to the session's current run
 */
export async function isHandedTo(folder, session, id) {
  return inFolder(folder, async () => {
    try {
      await lstat(recordOf(folder, session, id));
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw error;
    }
  });
}

/**
 * Starts a new run of the session, with none of the hand-overs recorded for its earlier runs.
 *
 * @param {string} folder the member's hand-overs folder
 * @param {import('../session-id.mjs').SessionId} session
 */
export async function startRun(folder, session) {
  for (const record of await recordsIn(folder)) if (record.session === session.toString()) await removeRecord(folder, record);
}

/**
 * @param {string} folder the member's hand-overs folder
 * @returns {Promise<{ name: string, message: string, session: string }[]>} the records it holds
 */
export async function handOverRecords(folder) {
  return recordsIn(folder);
}

/**
 * Removes those of `records` whose message is in `read`.
 *
 * @param {string} folder the member's hand-overs folder
 * @param {{ name: string, message: string }[]} records as `handOverRecords` listed them
 * @param {string[]} read ids of messages whose read the board's record holds
 */
export async function removeRecordsOfRead(folder, records, read) {
  const messages = new Set(read.map(String));
  for (const record of records) if (messages.has(record.message)) await removeRecord(folder, record);
}

function recordOf(folder, session, id) {
  return path.join(folder, `${id}.${session}`);
}

/** Removes whatever sits at the record's name. */
async function removeRecord(folder, { name }) {
  await rm(path.join(folder, name), { recursive: true, force: true });
}

/** The folder's records, by message and session. */
async function recordsIn(folder) {
  const names = await inFolder(folder, () => readdir(folder).catch((error) => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }));
  return names.map(recordNamed).filter(Boolean);
}

/**
 * @returns {Promise<T>} what `work` gives
 * @throws {BoardRefusal} `bad-record` where the folder, or one above it, is not a folder
 * @template T
 */
async function inFolder(folder, work) {
  try {
    return await work();
  } catch (error) {
    if (error?.code === 'ENOTDIR') {
      throw new BoardRefusal('bad-record', `the member's hand-overs ${folder} is not a folder`);
    }
    throw error;
  }
}

/** @returns {{ name: string, message: string, session: string } | undefined} the record a file of this name is, if it is one */
function recordNamed(name) {
  const [message, session, ...rest] = name.split('.');
  if (rest.length > 0 || !parses(BoardId, message) || !parses(SessionId, session)) return undefined;
  return { name, message, session };
}

function parses(type, text) {
  try {
    type.parse(text);
    return true;
  } catch (error) {
    if (error instanceof BoardRefusal) return false;
    throw error;
  }
}
