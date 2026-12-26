import { constants } from 'node:fs';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { runProcess } from '../run-board.mjs';
import { eventually } from '../../values/watchdog.mjs';

/**
 * What a case gives a board's commands to hold the first forwarder they start before it runs
 * anything of its own (`held-first-forwarder.mjs`), with the fixture's files in a folder of their own:
 *
 * - `env`, to add to the commands' environment;
 * - `pid()`, the held forwarder's process id once one has taken the fixture's marker, undefined before;
 * - `letGo(signal)`, which lets it run once it waits on the pipe, and does nothing where no
 *   forwarder took the marker;
 * - `close()`, the case's cleanup, after which no held forwarder is left: it moves the fixture's
 *   folder away, so a forwarder that has not taken the marker, or has and has not yet opened the
 *   pipe, fails and ends, and then kills the one the moved marker names, which can only be waiting
 *   on the pipe.
 *
 * @param {string} scratch a scratch folder of the case's own
 */
export async function heldForwarderEnv(scratch) {
  const folder = path.join(scratch, 'held-forwarder');
  const closed = `${folder}.closed`;
  await mkdir(folder);
  const marker = path.join(folder, 'marker');
  const { status, stderr } = await runProcess('mkfifo', [`${marker}.go`], { env: process.env });
  if (status !== 0) throw new Error(`mkfifo could not make the held forwarder's pipe: ${stderr}`);
  const pidIn = async (file) => Number(await readFile(file, 'utf8').catch(() => '')) || undefined;
  return {
    env: { NODE_OPTIONS: `--import=${new URL('./held-first-forwarder.mjs', import.meta.url).href}`, BOARD_HELD_FORWARDER_MARKER: marker },
    pid: () => pidIn(marker),
    letGo: async (signal) => {
      if ((await pidIn(marker)) === undefined) return;
      await eventually(signal, () => openedForWriting(`${marker}.go`), Boolean, 'the held forwarder waits on its pipe, and is let go');
    },
    close: async () => {
      await rename(folder, closed).catch((error) => { if (error?.code !== 'ENOENT') throw error; });
      const held = await pidIn(path.join(closed, 'marker'));
      if (held !== undefined) killedIfThere(held);
    },
  };
}

function killedIfThere(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

/** @returns {Promise<boolean>} whether the pipe was opened for writing and closed, which a reader waiting on it needs there to be */
async function openedForWriting(pipe) {
  try {
    await (await open(pipe, constants.O_WRONLY | constants.O_NONBLOCK)).close();
    return true;
  } catch (error) {
    if (error?.code === 'ENXIO') return false;
    throw error;
  }
}
