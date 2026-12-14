import { realpathSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

/**
 * Loaded with `--import` into one board command's process, by `startStoppedReader`: the first time
 * the process reads a file under the board's views folder, it stops itself (SIGSTOP) while it holds
 * that file open, as a member's process stopped from outside at that moment would. The board folder
 * is `BOARD_STOP_READING_UNDER`.
 *
 * Why it exists: a stop from outside lands between reads almost every time, since a read lasts a
 * fraction of a millisecond, so a case that stops a reader with a signal of its own would not test
 * a stop inside a read. The product gives no way to hold a reader there, rightly; this holds it from
 * outside the product, in the reader's own process.
 *
 * Of a views read, only a whole file read with `readFile` stops it: the mark's, which every views
 * read starts with, and a page's or a head's. A message's link and its line in a commit file are
 * read otherwise and never stop it, and a board whose mark is not there yet reads as holding
 * nothing without a `readFile`. So a case that stops a reader in its views read waits until the
 * board's views are published (`published()` of `boardFiles`) before it starts the reader.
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
const readFile = files.readFile;
files.readFile = async (file, ...rest) => {
  if (stopped || typeof file !== 'string' || !resolved(file).startsWith(views)) return readFile(file, ...rest);
  const handle = await files.open(file, 'r');
  try {
    stopOnce();
    return await handle.readFile(...rest);
  } finally {
    await handle.close();
  }
};
syncBuiltinESMExports();
