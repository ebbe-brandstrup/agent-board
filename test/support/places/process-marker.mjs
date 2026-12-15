import { closeSync, openSync, writeSync } from 'node:fs';

/**
 * For a fixture loaded into several processes that acts on one of them: makes `file`, which must not
 * be there, and writes this process's id in it.
 *
 * @param {string} file the marker
 * @returns {boolean} whether this process made it, and so is the one the fixture acts on
 * @throws the file system's error for anything but the marker being there, as where its folder is gone
 */
export function tookTheMarker(file) {
  try {
    const made = openSync(file, 'wx');
    writeSync(made, String(process.pid));
    closeSync(made);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}
