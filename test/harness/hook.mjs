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
  const hook = (command, input) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'] });
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr.on('data', (chunk) => { output.stderr += chunk; });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    record({ event: 'receiver-started', pid: child.pid });
    const ended = new Promise((resolve) => child.once('close', (status) => resolve({ status, value: output.stdout === '' ? undefined : JSON.parse(output.stdout), stderr: output.stderr })));
    return { child, ended };
  };
  return { record, hook };
}

/** The prefix that has a hook's shell stop itself before it starts its command, for a case to resume it. */
export const STOPPED_BEFORE_START = 'kill -STOP $$; exec ';
