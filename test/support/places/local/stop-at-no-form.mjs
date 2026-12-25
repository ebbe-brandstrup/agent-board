import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

/**
 * Loaded with `--import` into one board command's process, by `startStoppedAtNoForm`: the first time
 * the process reads the board folder's `form` and finds no file there, it stops itself (SIGSTOP)
 * once that read has answered, before the command goes on. The board folder is
 * `BOARD_STOP_AT_NO_FORM_IN`.
 *
 * Why it exists: a command finds a new board's folder naming no form only in the instant before
 * another command names it, so a case that hopes to land another command's naming and writing in
 * that instant would land it almost never. This holds the command there from outside the product,
 * in its own process, so another can name the board and write in it meanwhile.
 */
const require = createRequire(import.meta.url);
const form = path.join(path.resolve(process.env.BOARD_STOP_AT_NO_FORM_IN), 'form');
let stopped = false;

const files = require('node:fs').promises;
const readFile = files.readFile;
files.readFile = async (file, ...rest) => {
  try {
    return await readFile(file, ...rest);
  } catch (error) {
    if (!stopped && error?.code === 'ENOENT' && typeof file === 'string' && path.resolve(file) === form) {
      stopped = true;
      process.kill(process.pid, 'SIGSTOP');
    }
    throw error;
  }
};
syncBuiltinESMExports();
