import { link, opendir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { isDecided } from '../forwarder/decisions.mjs';
import { MAX_OUTBOX_ENTRIES } from '../forwarder/requests.mjs';
import { wroteNothing } from '../forwarder/submission.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { placedFromTemporary, temporaryNameFor, writeSynced } from './files.mjs';
import { makeOwnFolder } from './board-folders.mjs';

export { MAX_OUTBOX_ENTRIES };

/**
 * The most entries an outbox may hold and still be read (`readOutbox`), so no pass reads more than
 * this many names of one member. It is larger than `MAX_OUTBOX_ENTRIES` because a listing made while
 * another command renames its request into the outbox may miss that entry, so commands writing at
 * once can leave their outbox a few entries past their bound; such an outbox is still served, and
 * drains. Only entries made by something other than the member's commands take an outbox past this.
 */
export const MAX_SERVED_OUTBOX_ENTRIES = 2 * MAX_OUTBOX_ENTRIES;

/**
 * Reads a member's outbox as far as the bound allows: it stops after `MAX_SERVED_OUTBOX_ENTRIES` + 1
 * entries, whatever the outbox holds. Every entry counts, whatever its kind or name.
 *
 * @param {string} outbox
 * @param {{ openFolder?: typeof opendir }} [options] `openFolder` opens the outbox for reading, and
 *   defaults to `opendir`; a caller passes another only to observe how far the outbox is read
 * @returns {Promise<{ names: string[], overfull: boolean }>} where the outbox holds no more than the
 *   bound, the names of its requests (regular `.json` files whose names do not start with `.`) in
 *   order; where it holds more, no names and `overfull`. An outbox that is not there holds nothing.
 * @throws the error of an outbox that cannot be read, such as `EACCES`
 */
export async function readOutbox(outbox, { openFolder = opendir } = {}) {
  return outboxOf(await entriesOf(outbox, MAX_SERVED_OUTBOX_ENTRIES + 1, openFolder));
}

/**
 * The outbox a read gives from the entries it counted: where they are more than
 * `MAX_SERVED_OUTBOX_ENTRIES`, whatever their kind or name, no names and `overfull`; otherwise the
 * names of its requests, the regular `.json` files whose names do not start with `.`, in order.
 *
 * @param {{ name: string, isFile: () => boolean }[]} entries the outbox's entries, as a folder
 *   listing gives them
 * @returns {{ names: string[], overfull: boolean }}
 */
export function outboxOf(entries) {
  if (entries.length > MAX_SERVED_OUTBOX_ENTRIES) return { names: [], overfull: true };
  return { names: entries.filter(isRequest).map(({ name }) => name).sort(), overfull: false };
}

/**
 * Writes a member's request into its outbox, unless the outbox, counted with the request in it,
 * holds more than `MAX_OUTBOX_ENTRIES` entries.
 *
 * The request is written under a temporary name, which counts as an entry and which no reader takes
 * for a request; the outbox is counted with it there; and it is renamed to its request's name only
 * where that count is within the bound. Each request that stays was counted after every other that
 * stays had been written under one name or the other, so commands writing at once cannot all fit by
 * counting before each other's writes, and no request is withdrawn once a reader could have seen it.
 * A listing may still miss an entry that another command renames while it runs, so commands writing
 * at once can leave the outbox a few entries past the bound, which `MAX_SERVED_OUTBOX_ENTRIES`
 * leaves room for.
 *
 * The request never replaces one already in the outbox under its name: the temporary is linked
 * into place, which fails where the name is taken, and the temporary is removed either way. The
 * request under a name is therefore the first one written, whoever writes it again.
 *
 * A request whose temporary was removed meanwhile, as a stale one by another command of the member
 * that found it older than the staleness lease, is written again under a new temporary: the
 * request's name is its identity, so the second write is the same request.
 *
 * @param {import('./board-folders.mjs').OwnFolders} own the member's own folders, as `ownFoldersOf`
 *   gives them to a process the board's rule allows to write them
 * @param {{ name: string, text: string }} request the request's file name and text
 * @param {{ now: () => number, openFolder?: typeof opendir }} options `now` is milliseconds since the
 *   epoch, which stamps each temporary; `openFolder` opens the outbox for the count, and defaults to
 *   `opendir`; a caller passes another only to observe or to order the counts
 * @returns {Promise<string | undefined>} undefined where the request was written; where the outbox
 *   already held a request under that name, left as it was, that request's text
 * @throws {BoardRefusal} `outbox-full`, leaving nothing written, where the count is past the bound
 */
export async function writeIntoOutbox(own, { name, text }, { now, openFolder = opendir }) {
  const { outbox, member } = own;
  await makeOwnFolder(own, outbox);
  let existing;
  await placedFromTemporary(
    async () => {
      const temporary = path.join(outbox, temporaryNameFor(name, now()));
      await writeSynced(temporary, text);
      return temporary;
    },
    async (temporary) => {
      const counted = await entriesOf(outbox, MAX_OUTBOX_ENTRIES + 1, openFolder);
      if (counted.length > MAX_OUTBOX_ENTRIES) {
        await rm(temporary, { force: true });
        throw wroteNothing(new BoardRefusal(
          'outbox-full',
          `the outbox of ${member} holds ${MAX_OUTBOX_ENTRIES} entries or more, the most it may hold, so nothing was written; the board removes the requests it has decided, and anything else in ${outbox} must be removed by hand`,
        ));
      }
      const target = path.join(outbox, name);
      let taken = false;
      try {
        await link(temporary, target);
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
        taken = true;
      }
      await rm(temporary, { force: true });
      existing = taken ? await readFile(target, 'utf8') : undefined;
    },
  );
  return existing;
}

/**
 * The requests a member's command tidies away from its outbox before it works: those whose outcome
 * the record holds for that member, the fact a request asks for or a refusal of it.
 *
 * @param {{ record: import('../forwarder/decisions.mjs').RecordLookUp, owner: import('../member-id.mjs').MemberId, names: string[] }} input
 *   `names`, the requests in the member's outbox
 * @returns {string[]} the names to remove, in the order given
 */
export function tidiedAway({ record, owner, names }) {
  return names.filter((name) => isDecided(record, { owner, name }));
}

/** The outbox's entries, as far as the first `most` of them; an outbox that is not there has none. */
async function entriesOf(outbox, most, openFolder) {
  let folder;
  try {
    folder = await openFolder(outbox);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const entries = [];
  try {
    while (entries.length < most) {
      const entry = await folder.read();
      if (entry === null) break;
      entries.push(entry);
    }
  } finally {
    await folder.close();
  }
  return entries;
}

function isRequest(entry) {
  return entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.');
}
