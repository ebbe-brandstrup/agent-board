import { constants } from 'node:fs';
import { mkdir, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { allInTurn, runProcess } from '../run-board.mjs';
import { eventually } from '../../values/watchdog.mjs';

/**
 * What a case gives the board's commands a pi extension runs to make the board slow at a session's
 * end (`slow-board-command.mjs`), with the fixture's files in a folder of their own:
 *
 * - `env`, to add to pi's environment, which the commands inherit;
 * - `stopped()`, the process ids of the receivers asked to stop so far;
 * - `letGo(signal)`, which lets the held `board-state` for `session_shutdown` run, writing it its
 *   byte once it has the pipe open;
 * - `close()`, the case's cleanup, which ends every receiver asked to stop, as none ends on its own.
 *
 * @param {string} scratch a scratch folder of the case's own
 */
export async function slowBoardAtShutdown(scratch) {
  const folder = path.join(scratch, 'slow-board');
  await mkdir(folder);
  const go = path.join(folder, 'go');
  const { status, stderr } = await runProcess('mkfifo', [go, path.join(folder, 'stuck')], { env: process.env });
  if (status !== 0) throw new Error(`mkfifo could not make the slow board's pipe: ${stderr}`);
  const stopped = async () => (await readdir(folder)).filter((name) => name.startsWith('stopped-')).map((name) => Number(name.slice('stopped-'.length)));
  return {
    env: { NODE_OPTIONS: `--import=${probeIn(folder)}` },
    stopped,
    letGo: (signal) => eventually(signal, () => wroteAByte(go), Boolean, 'the held board-state waits on its pipe, and is written its byte'),
    close: async () => allInTurn((await stopped()).map((pid) => () => killedIfThere(pid))),
  };
}

/** The probe's URL, naming the fixture's `folder`. */
function probeIn(folder) {
  const probe = new URL('./slow-board-command.mjs', import.meta.url);
  probe.searchParams.set('folder', folder);
  return probe.href;
}

function killedIfThere(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

/** @returns {Promise<boolean>} whether a byte was written to the pipe, which needs a reader to have it open */
async function wroteAByte(pipe) {
  try {
    const writer = await open(pipe, constants.O_WRONLY | constants.O_NONBLOCK);
    try {
      await writer.write('g');
    } finally {
      await writer.close();
    }
    return true;
  } catch (error) {
    if (error?.code === 'ENXIO') return false;
    throw error;
  }
}
