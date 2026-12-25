import { readFileSync, realpathSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

/**
 * Loaded with `--import` into one forwarder's process, by `startForwarderStoppingBeforeTheMark`: the
 * first time the process is about to land a version of the publication mark that covers a commit, it
 * stops itself (SIGSTOP), so its publication is held with every other view of the commit written and
 * the mark not yet moved. The mark a forwarder writes as it makes the record names commit 0, and is
 * landed as it is. The board folder is `BOARD_STOP_BEFORE_MARK_UNDER`.
 *
 * Why it exists: a publication's writes take milliseconds, so a stop from outside would not land
 * between the last head and the mark. The product gives no way to hold a publication there,
 * rightly; this holds it from outside the product, in the forwarder's own process.
 */
const require = createRequire(import.meta.url);
const mark = `${path.join(realpathSync(process.env.BOARD_STOP_BEFORE_MARK_UNDER), 'views', 'published')}${path.sep}`;
let stopped = false;

function resolved(file) {
  const absolute = path.resolve(String(file));
  try {
    return path.join(realpathSync(path.dirname(absolute)), path.basename(absolute));
  } catch {
    return absolute;
  }
}

const files = require('node:fs').promises;
const link = files.link;
files.link = async (existing, made, ...rest) => {
  if (!stopped && resolved(made).startsWith(mark) && JSON.parse(readFileSync(existing, 'utf8')).commit > 0) {
    stopped = true;
    process.kill(process.pid, 'SIGSTOP');
  }
  return link(existing, made, ...rest);
};
syncBuiltinESMExports();
