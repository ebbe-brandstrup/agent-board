import { createRequire, syncBuiltinESMExports } from 'node:module';

/**
 * Stops this process with SIGSTOP the first time a rename or a link into a path `lands` matches
 * returns, before the write that made it runs its remaining steps. A case resumes the process with
 * SIGCONT. Both operations are watched, wherever they are imported from. A fixture loaded with
 * `--import` into a receiver's process calls it once, naming the record it pauses in.
 *
 * @param {RegExp} lands the paths whose landing stops the process
 */
export function pauseOnFirstLandingIn(lands) {
  const fs = createRequire(import.meta.url)('node:fs').promises;
  let paused = false;
  for (const operation of ['rename', 'link']) {
    const original = fs[operation];
    fs[operation] = async (from, to) => {
      await original(from, to);
      if (!paused && lands.test(String(to))) {
        paused = true;
        process.kill(process.pid, 'SIGSTOP');
      }
    };
  }
  syncBuiltinESMExports();
}
