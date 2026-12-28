import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { letGoOfReader, makeNamedPipe } from '../named-pipe.mjs';
import { allInTurn } from '../run-board.mjs';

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
  await makeNamedPipe(`${marker}.go`);
  const pidIn = async (file) => Number(await readFile(file, 'utf8').catch(() => '')) || undefined;
  return {
    env: { NODE_OPTIONS: `--import=${new URL('./held-first-forwarder.mjs', import.meta.url).href}`, BOARD_HELD_FORWARDER_MARKER: marker },
    pid: () => pidIn(marker),
    letGo: async (signal) => {
      if ((await pidIn(marker)) === undefined) return;
      await letGoOfReader(signal, `${marker}.go`, 'the held forwarder waits on its pipe, and is let go');
    },
    close: () => allInTurn([
      () => rename(folder, closed).catch((error) => { if (error?.code !== 'ENOENT') throw error; }),
      async () => {
        const held = await pidIn(path.join(closed, 'marker')) ?? await pidIn(marker);
        if (held !== undefined) killedIfThere(held);
      },
    ]),
  };
}

function killedIfThere(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}
