import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from '../values/watchdog.mjs';

/**
 * Makes temporary folders for one test file, each named from `prefix` under the system's temporary
 * folder with no symbolic link in its path, and removes every one it made
 * once the file's tests have run. Call it at the top level of a test file, where `after` belongs to
 * the file.
 *
 * @param {string} prefix
 * @returns {() => Promise<string>} makes one more folder and resolves to its path
 */
export function scratchFolders(prefix) {
  const made = [];
  after(() => Promise.all(made.map((folder) => rm(folder, { recursive: true, force: true }))));
  return async () => {
    const folder = await mkdtemp(path.join(await realpath(tmpdir()), prefix));
    made.push(folder);
    return folder;
  };
}
