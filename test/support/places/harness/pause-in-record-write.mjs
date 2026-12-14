import { createRequire, syncBuiltinESMExports } from 'node:module';

/**
 * Loaded with `--import` into a receiver's process: the first time the process lands a write of its
 * member's record, it stops itself with SIGSTOP as soon as the file operation that lands it returns,
 * before the write's remaining steps run. A case resumes it with SIGCONT. A write lands by renaming
 * or linking into the record's place in the member's state folder: the record's file, the place
 * itself for its first version, or a version's file in the place; a rename that only moves a version
 * folder on lands nothing and is passed over. Both operations are watched, wherever they are
 * imported from.
 */
const fs = createRequire(import.meta.url)('node:fs').promises;
const LANDS_IN_THE_MEMBER_RECORD = /\/\.state\/member(?:\.json|\/\d+\/\d+\.json)?$/;
let paused = false;

for (const operation of ['rename', 'link']) {
  const original = fs[operation];
  fs[operation] = async (from, to) => {
    await original(from, to);
    if (!paused && LANDS_IN_THE_MEMBER_RECORD.test(String(to))) {
      paused = true;
      process.kill(process.pid, 'SIGSTOP');
    }
  };
}
syncBuiltinESMExports();
