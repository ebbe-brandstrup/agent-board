import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { tookTheMarker } from '../process-marker.mjs';

/**
 * Loaded with `--import` into a board command's processes: it stops the first `board forward` process
 * that reaches the step `BOARD_STOP_IN_RECORD` names (SIGSTOP), while that process holds the board's
 * record for writing, and no other, nor that one again:
 *
 * - `commit`: as it is about to commit its first decision that recorded something, the decision made;
 * - `set-aside`: as it is about to set the board's views aside, by renaming their folder;
 * - `page-rewrite`: as it is about to remove a damaged page, to write it again from the record.
 *
 * The process makes the file `BOARD_STOP_IN_RECORD_MARKER` as it reaches the step, and writes its
 * process id in it (`tookTheMarker`); a process that finds the file there runs on. The marker is
 * taken at the step, not at the start, as a process started first may lose the board to another.
 *
 * Why it exists: a commit and a view's write each take milliseconds, so a stop from outside would not
 * land inside one. The product gives no way to hold either, rightly; this holds it from outside the
 * product, in the forwarder's own process.
 */
const STOPS = { commit: stopBeforeTheCommit, 'set-aside': stopBeforeTheSetAside, 'page-rewrite': stopBeforeThePageIsRemoved };

if (process.argv.includes('forward')) {
  const stopAt = STOPS[process.env.BOARD_STOP_IN_RECORD];
  if (stopAt === undefined) throw new Error(`BOARD_STOP_IN_RECORD is one of ${Object.keys(STOPS)}, not ${process.env.BOARD_STOP_IN_RECORD}`);
  await stopAt(() => {
    if (tookTheMarker(process.env.BOARD_STOP_IN_RECORD_MARKER)) process.kill(process.pid, 'SIGSTOP');
  });
}

async function stopBeforeTheCommit(stop) {
  const { DatabaseSync, StatementSync } = await import('node:sqlite');
  let counted = false;
  const run = StatementSync.prototype.run;
  StatementSync.prototype.run = function (...values) {
    if (this.sourceSQL.startsWith('UPDATE commits')) counted = true;
    return run.apply(this, values);
  };
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) {
    if (sql.startsWith('BEGIN')) counted = false;
    if (sql === 'COMMIT' && counted) stop();
    return exec.call(this, sql);
  };
}

function stopBeforeTheSetAside(stop) {
  stopBefore('rename', (from) => path.basename(from) === 'views', stop);
}

function stopBeforeThePageIsRemoved(stop) {
  stopBefore('rm', (place) => /^\d+$/.test(path.basename(place)) && path.basename(path.dirname(place)).startsWith('.posts-'), stop);
}

/** Stops the process before the first call of the file operation `name` whose path `isTheOne`. */
function stopBefore(name, isTheOne, stop) {
  const files = createRequire(import.meta.url)('node:fs').promises;
  const operation = files[name];
  files[name] = async (place, ...rest) => {
    if (isTheOne(String(place))) stop();
    return operation(place, ...rest);
  };
  syncBuiltinESMExports();
}
