import { spawn } from 'node:child_process';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';

/** The file of the `board` command, which every folder the build writes a command into holds. */
const BOARD_ENTRY = 'board.mjs';

/**
 * @param {string} running the file of the command that is running, as `process.argv[1]` has it,
 *   which may be a symbolic link, as a linked install's commands are
 * @returns {Promise<string>} the `board` entry beside that file once the links are followed: `bin`
 *   in a checkout or an install, the folder of the one-file builds otherwise
 */
export async function boardEntryBeside(running) {
  return path.join(path.dirname(await realpath(running)), BOARD_ENTRY);
}

/**
 * Starts `node entry ...args` detached from this process, in a session of its own, so it outlives
 * this command and whatever hook or terminal ran it, with `output`, a file this makes, as its
 * standard output and error, and nothing on its input.
 *
 * @param {{ entry: string, args: string[], env: Record<string, string | undefined>, output: string }} what
 * @returns {Promise<{ pid: number | undefined, ended: Promise<void> }>} the process's id, and a
 *   promise that resolves once it has ended or could not be started
 */
export async function launchDetached({ entry, args, env, output }) {
  const file = await open(output, 'a');
  try {
    const child = spawn(process.execPath, [entry, ...args], { detached: true, stdio: ['ignore', file.fd, file.fd], env });
    const ended = new Promise((resolve) => {
      child.once('exit', () => resolve());
      child.once('error', () => resolve());
    });
    child.unref();
    return { pid: child.pid, ended };
  } finally {
    await file.close();
  }
}
