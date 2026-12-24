import { closeSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Loaded with `--import` into the board's commands a pi extension runs, as a board slow to answer
 * at a session's end would make them (`slowBoardAtShutdown`), with the fixture's files in the folder
 * named by the `folder` parameter of the URL it is imported by, so the commands find it through
 * `NODE_OPTIONS` alone. pi's own Node, which runs with the same `NODE_OPTIONS` as the commands it
 * starts, loads it too, and it does nothing there, as pi runs neither command:
 *
 * - `board-state` recording `session_shutdown` is held before anything of its own runs, until a
 *   byte is written to the named pipe `go`. It waits for the byte, not for the pipe's end, and opens
 *   the pipe again where it ends with none, so a writer that opens and closes it around this
 *   process's own open cannot leave it waiting;
 * - a receiver asked to stop with SIGTERM writes `stopped-<its pid>`, then never ends on its own: it
 *   waits on the named pipe `stuck`, which nothing opens for writing.
 */
const folder = new URL(import.meta.url).searchParams.get('folder');
const command = path.basename(process.argv[1] ?? '');
if (command === 'board-state.mjs' && process.argv.includes('session_shutdown')) waitForAByte(path.join(folder, 'go'));
if (command === 'board-receive.mjs') {
  process.once('SIGTERM', () => {
    writeFileSync(path.join(folder, `stopped-${process.pid}`), '');
    readFileSync(path.join(folder, 'stuck'));
  });
}

function waitForAByte(pipe) {
  for (let read = 0; read === 0;) {
    const fd = openSync(pipe, 'r');
    read = readSync(fd, Buffer.alloc(1));
    closeSync(fd);
  }
}
