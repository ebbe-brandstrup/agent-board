import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

/**
 * What a stand-in session shares: running a hook command through `sh -c` with its event on standard
 * input, as the harnesses run their hooks, and recording each thing it does as one JSON line in
 * its events file.
 *
 * @param {string} events the events file
 */
export function standIn(events) {
  const record = (event) => appendFileSync(events, `${JSON.stringify(event)}\n`);
  /**
   * Runs `command` with `input` on its standard input, in `cwd` and with `env` added to this
   * process's, recording its start as `started` unless that is null. `ended` resolves to its
   * `status`, its `stdout` and `stderr` as written, and its `value`, the JSON its standard output
   * is where it is JSON.
   */
  const hook = (command, input, { cwd, env, started = 'receiver-started' } = {}) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'], cwd, env: { ...process.env, ...env } });
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr.on('data', (chunk) => { output.stderr += chunk; });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    if (started !== null) record({ event: started, pid: child.pid });
    const ended = new Promise((resolve) => child.once('close', (status) => resolve({ status, value: jsonOrUndefined(output.stdout), stdout: output.stdout, stderr: output.stderr })));
    return { child, ended };
  };
  return { record, hook };
}

function jsonOrUndefined(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The prefix that has a hook's shell stop itself before it starts its command, for a case to resume it. */
export const STOPPED_BEFORE_START = 'kill -STOP $$; exec ';
