import { realpathSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

/**
 * Loaded with `--import` into one board command's process, by `startStoppedReader`: the first time
 * the process opens a file under the board's views folder, it stops itself (SIGSTOP) once the open
 * has returned, while it holds that file open, as a member's process stopped from outside in the
 * middle of a read would. The board folder
 * is `BOARD_STOP_READING_UNDER`.
 *
 * Why it exists: a stop from outside lands between reads almost every time, since a read lasts a
 * fraction of a millisecond, so a case that stops a reader with a signal of its own would not test
 * a stop inside a read. The product gives no way to hold a reader there, rightly; this holds it from
 * outside the product, in the reader's own process.
 *
 * Every file a views read opens stops it, whether it is opened by `open` or read whole by
 * `readFile`: the mark's, which every views read starts with, a page's, a head's or a commit file's.
 * A message's link is read without opening a file, and a board whose mark is not there yet reads as
 * holding nothing without opening one. So a case that stops a reader in its views read waits until
 * the board's views are published (`published()` of `boardFiles`) before it starts the reader.
 */
const require = createRequire(import.meta.url);
const root = realpathSync(process.env.BOARD_STOP_READING_UNDER);
const views = `${path.join(root, 'views')}${path.sep}`;
let stopped = false;

function stopOnce() {
  if (stopped) return;
  stopped = true;
  process.kill(process.pid, 'SIGSTOP');
}

function resolved(file) {
  const absolute = path.resolve(String(file));
  try {
    return path.join(realpathSync(path.dirname(absolute)), path.basename(absolute));
  } catch {
    return absolute;
  }
}

const files = require('node:fs').promises;
const open = files.open;
files.open = async (file, ...rest) => {
  const handle = await open(file, ...rest);
  if (!stopped && typeof file === 'string' && resolved(file).startsWith(views)) stopOnce();
  return handle;
};
const readFile = files.readFile;
files.readFile = async (file, ...rest) => {
  if (stopped || typeof file !== 'string' || !resolved(file).startsWith(views)) return readFile(file, ...rest);
  const handle = await open(file, 'r');
  try {
    stopOnce();
    return await handle.readFile(...rest);
  } finally {
    await handle.close();
  }
};
syncBuiltinESMExports();
