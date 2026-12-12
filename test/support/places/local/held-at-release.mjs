import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { commandPath } from '../commands.mjs';
import { runProcess, valueOf } from '../run-board.mjs';
import { eventually } from '../../values/watchdog.mjs';

/**
 * A folder holding a `board.mjs` that runs the package's `board` command as it is, except that the
 * first forwarder run from it after `arm()` that is about to remove its own lease record, as a
 * forwarder ending idle does, waits there until `letGo()`: it has decided to stop, and its record
 * is still live. Every other removal is made as the command makes it. A board command run from
 * this file (`run`) starts its forwarder from it too, as the `board` entry beside the running
 * command.
 *
 * Why it exists: a case that writes a request "as its forwarder ends idle" needs that write to land
 * in the moment between the forwarder deciding to end and its record going, and the product gives
 * no way to hold a forwarder there, rightly: a switch only tests set is not part of the board. This
 * wrapper holds it from outside, through the board's own rule that a command starts its forwarder
 * from the entry beside it, so the forwarder under test is the real one. Replacing it with a wait
 * on time, or with a post made after the forwarder has gone, would no longer put the write in that
 * moment, and the case would pass without testing it.
 *
 * @param {string} scratch a folder of the case's own
 * @returns {Promise<{ run: (board: object, args: string[]) => Promise<{ status: number, value: unknown }>, arm: () => Promise<void>,
 *   stopping: (signal: AbortSignal) => Promise<number>, letGo: () => Promise<void> }>} `stopping`
 *   resolves to the pid of the forwarder that waits, once one does
 */
export async function entryHeldAtRelease(scratch) {
  const folder = path.join(scratch, 'commands');
  const control = path.join(scratch, 'control');
  await mkdir(folder);
  await mkdir(control);
  const entry = path.join(folder, 'board.mjs');
  await writeFile(entry, heldAtRelease({ control, board: pathToFileURL(commandPath('board')).href }));
  const stopping = path.join(control, 'stopping');
  return {
    run: async (board, args) => valueOf(await runProcess(process.execPath, [entry, ...args], { env: board.envOf() })),
    arm: () => writeFile(path.join(control, 'armed'), ''),
    stopping: async (signal) => Number(await eventually(signal, () => readFile(stopping, 'utf8').catch(() => ''), (pid) => pid !== '', 'a forwarder ending idle waits before it removes its record')),
    letGo: () => writeFile(path.join(control, 'go'), ''),
  };
}

function heldAtRelease({ control, board }) {
  return `import fsp from 'node:fs/promises';
import { existsSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
const control = ${JSON.stringify(control)};
const rm = fsp.rm;
fsp.rm = async (file, options) => {
  if (isOwnRecord(String(file)) && tookTheTurn()) await letGo();
  return rm(file, options);
};
syncBuiltinESMExports();
await import(${JSON.stringify(board)});

function isOwnRecord(file) {
  if (path.basename(path.dirname(file)) !== 'forwarders' || !file.endsWith('.json')) return false;
  try {
    return JSON.parse(readFileSync(file, 'utf8')).pid === String(process.pid);
  } catch {
    return false;
  }
}

function tookTheTurn() {
  try {
    renameSync(path.join(control, 'armed'), path.join(control, 'taken'));
  } catch {
    return false;
  }
  writeFileSync(path.join(control, 'stopping.tmp'), String(process.pid));
  renameSync(path.join(control, 'stopping.tmp'), path.join(control, 'stopping'));
  return true;
}

function letGo() {
  const go = path.join(control, 'go');
  return new Promise((resolve) => {
    const watcher = watch(control, () => {
      if (existsSync(go)) {
        watcher.close();
        resolve();
      }
    });
    if (existsSync(go)) {
      watcher.close();
      resolve();
    }
  });
}
`;
}
