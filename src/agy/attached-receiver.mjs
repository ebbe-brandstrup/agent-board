import path from 'node:path';
import { BoardId } from '../ids.mjs';
import { jsonObjectOrUndefined } from '../receiver/json-object.mjs';

/**
 * Where a conversation keeps the id of its own receiver that attached last, in the conversation's
 * own folder, where no other conversation writes.
 *
 * @param {string} artifactDirectoryPath the conversation's folder, as agy names it to its hooks
 * @returns {string}
 */
export function attachedReceiverFile(artifactDirectoryPath) {
  return `${artifactDirectoryPath}/scratch/agent-board-attached-receiver.json`;
}

/**
 * The same file, addressed from agy's data folder (`ANTIGRAVITY_APP_DATA_DIR`) and the
 * conversation's session id, as a receiver knows them.
 *
 * @param {string} dataFolder
 * @param {string} session
 * @returns {string}
 */
export function attachedReceiverIn(dataFolder, session) {
  return attachedReceiverFile(path.join(dataFolder, 'brain', String(session)));
}

/**
 * Serialises the attached receiver id for the conversation's file.
 *
 * @param {import('../ids.mjs').BoardId | string} receiver
 * @returns {string}
 * @throws {import('../refusal.mjs').BoardRefusal} where `receiver` is not a `BoardId`
 */
export function serialiseAttachedReceiver(receiver) {
  const id = BoardId.parse(String(receiver)).toString();
  return JSON.stringify({ receiver: id });
}

/**
 * Parses the conversation's attached-receiver file, failing open on damaged or unexpected content.
 *
 * @param {string} text
 * @returns {string | undefined} the receiver's `BoardId` text, or `undefined` where the text does
 *   not hold one
 */
export function parseAttachedReceiver(text) {
  const parsed = jsonObjectOrUndefined(text);
  if (typeof parsed?.receiver !== 'string') return undefined;
  try {
    return BoardId.parse(parsed.receiver).toString();
  } catch {
    return undefined;
  }
}
