import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const RECORDS = new URL('../../../../src/local/forwarder-record.mjs', import.meta.url).href;

/** The environment variable whose value the stand-in writes to its log, so a case sees the environment the forwarder was run with. */
export const TOLD = 'TOLD_TO_THE_FORWARDER';

/**
 * A folder of commands whose `board.mjs` stands in for the `board` entry a starter runs a forwarder
 * from. Each run writes to a log what it was run with, `{ args, told, cwd, pid }`, and then does what
 * the case last said with `behave`:
 *
 * - `stdout`, `stderr`: a line to write to each.
 * - `lease`: `{ forwarders, holder, now, length, pid }` writes a forwarder's lease record in the
 *   forwarders folder, live from `now` for `length`, naming `pid`, or its own process where `pid` is
 *   `'own'`, as a forwarder that claimed the board, or lost it to another, would leave it.
 * - `waitFor`: a file it waits to appear before it ends, so it neither claims nor ends until the case
 *   lets it.
 * - `exit`: its exit code, 1 where not given.
 *
 * @param {string} scratch a folder of the case's own
 * @returns {Promise<{ running: string, folder: string, runs: () => Promise<object[]>, behave: (behaviour: object) => Promise<void> }>}
 *   `running`, the stand-in's file, as a command's own file is given to the starter
 */
export async function fakeBoardEntryIn(scratch) {
  const folder = path.join(scratch, 'commands');
  await mkdir(folder);
  const log = path.join(scratch, 'runs.log');
  const told = path.join(scratch, 'behaviour.json');
  await writeFile(told, '{}');
  await writeFile(path.join(folder, 'board.mjs'), standIn({ log, told }));
  return {
    running: path.join(folder, 'board.mjs'),
    folder,
    runs: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    behave: (behaviour) => writeFile(told, JSON.stringify(behaviour)),
  };
}

function standIn({ log, told }) {
  return `import { appendFileSync, existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import path from 'node:path';
import { forwarderRecord, serialiseForwarderRecord } from ${JSON.stringify(RECORDS)};
const behaviour = JSON.parse(readFileSync(${JSON.stringify(told)}, 'utf8'));
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), told: process.env.${TOLD}, cwd: process.cwd(), pid: process.pid }) + '\\n');
if (behaviour.stdout !== undefined) process.stdout.write(behaviour.stdout + '\\n');
if (behaviour.stderr !== undefined) process.stderr.write(behaviour.stderr + '\\n');
if (behaviour.lease !== undefined) {
  const { forwarders, holder, now, length, pid } = behaviour.lease;
  mkdirSync(forwarders, { recursive: true });
  writeFileSync(path.join(forwarders, holder + '.json'), serialiseForwarderRecord(forwarderRecord(holder, now, length, pid === 'own' ? String(process.pid) : pid)));
}
process.exitCode = behaviour.exit ?? 1;
const { waitFor } = behaviour;
if (waitFor !== undefined) {
  const watcher = watch(path.dirname(waitFor), () => {
    if (existsSync(waitFor)) watcher.close();
  });
  if (existsSync(waitFor)) watcher.close();
}
`;
}

/**
 * What a board opened in a case's own process is given to start forwarders with, where the case wants
 * none started: the file of a command in a folder that is not there, so there is no `board` entry
 * beside it to start one from, as for a command whose folder was removed while it ran. Its starter
 * answers that no forwarder could be had.
 *
 * @param {string} scratch a folder of the case's own
 * @returns {{ running: string, env: Record<string, string> }} as `openLocalBoard` and `forwarderStarter` take them
 */
export function withoutBoardEntry(scratch) {
  return { running: path.join(scratch, 'no-commands-here', 'board.mjs'), env: {} };
}
