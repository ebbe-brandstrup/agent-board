import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ULID_SOURCE } from '../ids.mjs';
import { boardName, isStale, keptReadsFolders } from './kept-reads.mjs';

const KEPT_ID = new RegExp(`^${ULID_SOURCE}$`);

/**
 * A member's kept reads on a board (`KeptReads`), as one empty file per id in the member's folder
 * (`keptReadsFolders`), when it was kept being the file's modification time. One file per id lets a
 * door and the member's receiver keep and let go ids at once without either losing the other's.
 *
 * `letGoStale` lets go every read of the board kept for its `keptReadsFor` (`isStale`), for any member,
 * so a member that never runs on this machine again leaves no read kept for ever.
 *
 * @param {Readonly<import('../config.mjs').LocalBoard | import('../config.mjs').NatsBoard> & { stateFolder: string }} config
 *   the board's configuration as `readConfig` answers it, which names the board (`boardName`), where
 *   this run keeps what it keeps, and how long a read is kept, its `keptReadsFor`
 * @param {{ toString: () => string }} member
 * @returns {import('./read-door.mjs').KeptReads}
 */
export function keptReadsIn(config, member) {
  const folders = keptReadsFolders({ stateFolder: config.stateFolder, board: boardName(config), member });
  return {
    held: async () => (await heldIn(folders.member)).map(({ id }) => id),
    keep: async (ids) => {
      if (ids.length === 0) return;
      await mkdir(folders.member, { recursive: true });
      for (const id of ids) await writeFile(path.join(folders.member, id), '', { flag: 'a' });
    },
    letGo: async (ids) => {
      for (const id of ids) await rm(path.join(folders.member, id), { force: true });
    },
    letGoStale: async (now) => {
      for (const member of await entriesOf(folders.board)) {
        const folder = path.join(folders.board, member);
        for (const { id, keptAt } of await heldIn(folder)) if (isStale(keptAt, now, config.keptReadsFor)) await rm(path.join(folder, id), { force: true });
      }
    },
  };
}

async function heldIn(folder) {
  const held = [];
  for (const id of (await entriesOf(folder)).filter((name) => KEPT_ID.test(name))) {
    const kept = await stat(path.join(folder, id)).catch(() => undefined);
    if (kept !== undefined) held.push({ id, keptAt: kept.mtimeMs });
  }
  return held;
}

async function entriesOf(folder) {
  try {
    return await readdir(folder);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return [];
    throw error;
  }
}
