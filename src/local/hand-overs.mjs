import { access, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { BoardId } from '../ids.mjs';
import { SessionId } from '../session-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { makeBoardFolder, removeIfPresent } from './files.mjs';

/**
 * A member's record of what its receivers handed to the current run of each of its sessions, in a
 * folder of the member's state that only the member writes and nothing removes: one empty file per
 * hand-over, named by the message's id and the session's id joined by a `.`, which neither id
 * contains. A file is made once, exclusively, so of receivers recording the same hand-over at once
 * exactly one makes it, and nothing rewrites it.
 *
 * What a receiver reads to learn whether its session was handed a message is that one file,
 * whatever other sessions were handed, so a receiver's cost follows the member's unread messages,
 * never the number of sessions or their records.
 *
 * Records are removed one file at a time, by name, and never with the folder that holds them, so a
 * record made while others are removed is made whole or not at all: it can only be left behind, as
 * one of a message already read, which no receiver asks about. A message's records are removed only
 * once the board's record holds its read, which is never undone, and a record of a read message is
 * never consulted, so they are removed when a receiver arms rather than by the read itself;
 * `startRun` removes a session's records whenever a new run of it starts. Only a regular file named
 * by a message id and a session id is a record: anything else in the folder is passed over and left.
 */

/**
 * @param {{ root: string, folder: string }} where the board folder, and the member's hand-overs folder in it
 * @param {import('../session-id.mjs').SessionId} session
 * @param {import('../ids.mjs').BoardId} id the message
 * @returns {Promise<boolean>} true where this call recorded the hand-over, false where it was recorded already
 */
export async function recordHandOver({ root, folder }, session, id) {
  await makeBoardFolder(root, folder);
  try {
    await (await open(recordOf(folder, session, id), 'wx')).close();
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

/**
 * @param {string} folder the member's hand-overs folder
 * @param {import('../session-id.mjs').SessionId} session
 * @param {import('../ids.mjs').BoardId} id the message
 * @returns {Promise<boolean>} whether the message was handed to the session's current run
 */
export async function isHandedTo(folder, session, id) {
  try {
    await access(recordOf(folder, session, id));
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Starts a new run of the session, with none of the hand-overs recorded for its earlier runs.
 *
 * @param {string} folder the member's hand-overs folder
 * @param {import('../session-id.mjs').SessionId} session
 */
export async function startRun(folder, session) {
  for (const record of await recordsIn(folder)) if (record.session === session.toString()) await removeIfPresent(path.join(folder, record.name));
}

/**
 * @param {string} folder the member's hand-overs folder
 * @returns {Promise<string[]>} the ids of the messages it holds records of, each once
 */
export async function messagesHandedOver(folder) {
  return [...new Set((await recordsIn(folder)).map(({ message }) => message))];
}

/**
 * Removes the records of each message in `read`.
 *
 * @param {string} folder the member's hand-overs folder
 * @param {string[]} read ids of messages whose read the board's record holds
 */
export async function removeHandOversOfRead(folder, read) {
  const messages = new Set(read.map(String));
  for (const record of await recordsIn(folder)) if (messages.has(record.message)) await removeIfPresent(path.join(folder, record.name));
}

function recordOf(folder, session, id) {
  return path.join(folder, `${id}.${session}`);
}

/** The folder's records, by message and session. */
async function recordsIn(folder) {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error) => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter((entry) => entry.isFile()).map(({ name }) => recordNamed(name)).filter(Boolean);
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
