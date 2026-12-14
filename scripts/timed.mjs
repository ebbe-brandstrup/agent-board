#!/usr/bin/env node
/**
 * Runs a gate and reports how long it took: `node scripts/timed.mjs <name> -- <shell command>` runs
 * the one shell command given after `--` with `sh -c`, so a chain joined with `&&` runs as one,
 * passing its output through; then prints `<name> gate wall time: <seconds> s` as the last line on
 * standard output and exits with the command's status. A shell ended by a signal exits as a shell
 * reports it, 128 plus the signal's number. Given anything but a name, `--` and one command, it
 * runs nothing, prints its usage on standard error and exits 2.
 *
 * The command is taken as one string rather than as words, because words joined and parsed again
 * by the shell lose the quoting they were typed with.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:os';
import { wallTimeLine } from './wall-time.mjs';

const USAGE = 'usage: node scripts/timed.mjs <name> -- <shell command>';

/** @returns {{ name: string, command: string } | undefined} the gate and its command, where the arguments are exactly those */
function gateFrom(args) {
  const [name, separator, command, ...rest] = args;
  const given = name !== undefined && separator === '--' && command !== undefined && command !== '' && rest.length === 0;
  return given ? { name, command } : undefined;
}

function statusOf(code, signal) {
  return signal === null ? code : 128 + constants.signals[signal];
}

async function runTimed({ name, command }) {
  const started = performance.now();
  const child = spawn(command, { shell: true, stdio: 'inherit' });
  const [code, signal] = await once(child, 'exit');
  console.log(wallTimeLine(name, performance.now() - started));
  return statusOf(code, signal);
}

const gate = gateFrom(process.argv.slice(2));
if (gate === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  process.exitCode = await runTimed(gate);
}
