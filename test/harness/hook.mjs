import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { processIdentity } from '../../src/harness-process.mjs';

/**
 * What a stand-in session shares: running a hook command through `sh -c` with its event on standard
 * input, as the harnesses run their hooks, and recording each thing it does as one JSON line in
 * its events file. Each process a hook starts is also recorded in the processes file beside it
 * (`processesFileOf`), with the start the host reads for it, so a case's cleanup signals it only
 * while its id is still its own.
 *
 * @param {string} events the events file
 */
export function standIn(events) {
  const record = (event) => appendFileSync(events, `${JSON.stringify(event)}\n`);
  const recordProcess = (fact) => appendFileSync(processesFileOf(events), `${JSON.stringify(fact)}\n`);
  /**
   * Runs `command` with `input` on its standard input, in `cwd` and with `env` added to this
   * process's. Unless `started` is null, it records `started` with the process id as it starts the
   * command, before anything the stand-in records after calling it, and then the process with its
   * start in the processes file. A stand-in killed before that start is read leaves the process out
   * of the processes file. The start is read after the spawn, so a command that exits at once, its
   * id given to another process before the read, is recorded with that other process's start; as
   * with `signalledIfStill`'s window, no platform offers a spawn that answers the start too. `ended` resolves, once the process is recorded, to its `status`, its
   * `stdout` and `stderr` as written, and its `value`, the JSON its standard output is where it is
   * JSON.
   */
  const hook = (command, input, { cwd, env, started = 'receiver-started' } = {}) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'], cwd, env: { ...process.env, ...env } });
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr.on('data', (chunk) => { output.stderr += chunk; });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const closed = new Promise((resolve) => child.once('close', (status) => resolve({ status, value: jsonOrUndefined(output.stdout), stdout: output.stdout, stderr: output.stderr })));
    if (started !== null) record({ event: started, pid: child.pid });
    const processRecorded = started === null ? undefined : processIdentity(child.pid).then((identity) => recordProcess({ pid: child.pid, startedAt: identity?.startedAt }));
    return { child, ended: Promise.all([closed, processRecorded]).then(([ended]) => ended) };
  };
  return { record, hook };
}

/** The file beside a stand-in's events file that holds each process its hooks started, `{ pid, startedAt }`. */
export const processesFileOf = (events) => `${events}.processes`;

function jsonOrUndefined(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The prefix that has a hook's shell stop itself before it starts its command, for a case to resume it. */
export const STOPPED_BEFORE_START = 'kill -STOP $$; exec ';
