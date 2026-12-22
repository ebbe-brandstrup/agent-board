import { closeSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Loaded with `--import` into the board's commands a pi extension runs, as a board slow to answer
 * at a session's end would make them (`slowBoardAtShutdown`), with the fixture's files in the folder
 * `BOARD_SLOW_BOARD`:
 *
 * - `board-state` recording `session_shutdown` is held before anything of its own runs, until a
 *   byte is written to the named pipe `go`. It waits for the byte, not for the pipe's end, and opens
 *   the pipe again where it ends with none, so a writer that opens and closes it around this
 *   process's own open cannot leave it waiting;
 * - a receiver asked to stop with SIGTERM writes `stopped-<its pid>`, then never ends on its own: it
 *   waits on the named pipe `stuck`, which nothing opens for writing.
 */
const folder = process.env.BOARD_SLOW_BOARD;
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
