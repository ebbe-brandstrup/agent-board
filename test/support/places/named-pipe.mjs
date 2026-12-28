import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { runProcess } from './run-board.mjs';
import { eventually } from '../values/watchdog.mjs';

/**
 * A named pipe that holds a process where it reads the pipe until the case lets it go. Whichever comes
 * first, the read or the letting go, waits for the other, so neither can miss it.
 */

/** Makes the named pipe `file`. */
export async function makeNamedPipe(file) {
  const { status, stderr } = await runProcess('mkfifo', [file], { env: process.env });
  if (status !== 0) throw new Error(`mkfifo could not make the named pipe ${file}: ${stderr}`);
}

/** Lets go the process that reads `file`, once one does; `what` names it where none does within the watchdog. */
export async function letGoOfReader(signal, file, what) {
  await eventually(signal, () => openedForWriting(file), Boolean, what);
}

/** @returns {Promise<boolean>} whether the pipe was opened for writing and closed, which a reader waiting on it needs there to be */
async function openedForWriting(file) {
  try {
    await (await open(file, constants.O_WRONLY | constants.O_NONBLOCK)).close();
    return true;
  } catch (error) {
    if (error?.code === 'ENXIO') return false;
    throw error;
  }
}
