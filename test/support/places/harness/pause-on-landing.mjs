import { createRequire, syncBuiltinESMExports } from 'node:module';

/**
 * Stops this process with SIGSTOP once the `nth` rename or link into a path `lands` matches has
 * returned, before the write that made it runs its remaining steps, and never again. A case resumes
 * the process with SIGCONT. Both operations are watched, wherever they are imported from. A fixture
 * loaded with `--import` into a board command's process calls it once, naming the record it pauses in.
 *
 * @param {RegExp} lands the paths whose landing is counted
 * @param {{ nth?: number }} [options] which landing stops the process, the first by default
 */
export function pauseOnLanding(lands, { nth = 1 } = {}) {
  const fs = createRequire(import.meta.url)('node:fs').promises;
  let landed = 0;
  for (const operation of ['rename', 'link']) {
    const original = fs[operation];
    fs[operation] = async (from, to) => {
      await original(from, to);
      if (lands.test(String(to)) && ++landed === nth) process.kill(process.pid, 'SIGSTOP');
    };
  }
  syncBuiltinESMExports();
}
