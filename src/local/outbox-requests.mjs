import path from 'node:path';
import { parseRequest, serialiseRequest } from '../forwarder/requests.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { clearStaleInOwnFolders, removeInOwnFolder } from './board-folders.mjs';
import { requestOrUndefined } from './forwarder.mjs';
import { readOutbox, tidiedAway, writeIntoOutbox } from './outbox.mjs';
import { readLookUp, unlessTheViewsCannotBeRead } from './view-reads.mjs';

/**
 * The requests in a member's outbox, as its own commands handle them: written, looked through for what
 * they ask, and removed once the views show their outcome. Each takes the member's own folders, or
 * the outbox among them, as `ownFoldersOf` gives them.
 */

/** Writes a request into the member's outbox, as `writeIntoOutbox` does, and says what the request already there under its name asks for. */
export async function writeRequest(own, name, request, { clock }) {
  const first = await writeIntoOutbox(own, { name, text: serialiseRequest(request) }, { now: clock.now });
  return { remove: () => removeInOwnFolder(own, path.join(own.outbox, name)), existing: first === undefined ? undefined : postAsked(own.member, first) };
}

/** What the request already in an outbox asks for, as a post of the outbox's member; undefined where it asks for none. */
function postAsked(member, text) {
  try {
    const { to, text: said, replyTo } = parseRequest(text);
    return { from: member, to, text: said, replyTo };
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

/** The ids of the messages for which the member's outbox asks for the fact `fact`. */
export async function askedBy(outbox, fact) {
  const asked = new Set();
  for (const name of (await readOutbox(outbox)).names) {
    const request = requestOrUndefined(name);
    if (request?.fact === fact) asked.add(request.message.toString());
  }
  return asked;
}

/**
 * Clears the member's stale temporary files, and removes its outbox requests whose outcome the views
 * show; where the views cannot be read, it removes none.
 */
export async function tidyOutbox(folder, own, { clock, leases }) {
  await clearStaleInOwnFolders(own, clock.now(), leases.staleWrite);
  const { names } = await readOutbox(own.outbox);
  if (names.length === 0) return;
  const lookUp = await unlessTheViewsCannotBeRead(() => readLookUp(folder, own.member, { names, ids: names.map((name) => requestOrUndefined(name)?.message).filter((id) => id !== undefined) }), undefined);
  if (lookUp === undefined) return;
  const decided = tidiedAway({ record: lookUp, owner: own.member, names });
  for (const name of decided) await removeInOwnFolder(own, path.join(own.outbox, name));
}
