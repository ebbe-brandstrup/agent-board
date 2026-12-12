import { spawn } from 'node:child_process';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';

/** The file of the `board` command, which every folder the build writes a command into holds. */
export const BOARD_ENTRY = 'board.mjs';

/**
 * @param {string} running the file of the command that is running, which may be a symbolic link, as
 *   a linked install's commands are
 * @returns {Promise<string>} the `board` entry beside that file once the links are followed: `bin`
 *   in a checkout or an install, the folder of the one-file builds otherwise
 */
export async function boardEntryBeside(running) {
  return path.join(path.dirname(await realpath(running)), BOARD_ENTRY);
}

/**
 * Starts `node entry ...args` in the folder `cwd`, detached from this process, in a session of its
 * own, so it outlives this command and whatever hook or terminal ran it, with `output`, a file this
 * makes, as its standard output and error, and nothing on its input.
 *
 * It runs in `cwd` rather than in the folder its starter was run from, so it holds no folder of the
 * starter's, and the processes started for one folder are the ones whose working folder it is.
 *
 * @param {{ entry: string, args: string[], env: Record<string, string | undefined>, cwd: string, output: string }} what
 * @returns {Promise<{ pid: number | undefined, ended: Promise<void>, end: () => void }>} the process's
 *   id, a promise that resolves once it has ended or could not be started, and `end`, which kills it
 *   with SIGKILL where it has not ended yet and does nothing where it has
 * @throws the file system's error where `output` cannot be made
 */
export async function launchDetached({ entry, args, env, cwd, output }) {
  const file = await open(output, 'a');
  try {
    const child = spawn(process.execPath, [entry, ...args], { cwd, detached: true, stdio: ['ignore', file.fd, file.fd], env });
    const ended = new Promise((resolve) => {
      child.once('exit', () => resolve());
      child.once('error', () => resolve());
    });
    child.unref();
    return { pid: child.pid, ended, end: () => child.kill('SIGKILL') };
  } finally {
    await file.close();
  }
}
