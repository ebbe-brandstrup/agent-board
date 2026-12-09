/**
 * Runs a command a test started, such as a forwarder, and ends it with its test.
 *
 * The test holds the other end of this process's file descriptor 3, a socket on which this process
 * reports the command's process id. When that end closes, as it does when the test ends, when its
 * file's process is stopped or when it is killed from outside, this process lets the command go on
 * (SIGCONT, since a test may have stopped it), asks it to stop (SIGTERM), and kills it should it not.
 * It is never itself stopped by a test, so it always hears the end.
 *
 * Usage: node forwarder-supervisor.mjs <script> [arguments...]
 */
import { spawn } from 'node:child_process';
import net from 'node:net';

const GRACE_MS = 10_000;

const [script, ...args] = process.argv.slice(2);
const child = spawn(process.execPath, [script, ...args], { stdio: 'inherit' });
const lifeline = new net.Socket({ fd: 3, readable: true, writable: true });
lifeline.on('error', () => {});
lifeline.write(`${child.pid}\n`);

let ending = false;
const end = () => {
  if (ending || child.exitCode !== null || child.signalCode !== null) return;
  ending = true;
  child.kill('SIGCONT');
  child.kill('SIGTERM');
  setTimeout(() => child.kill('SIGKILL'), GRACE_MS).unref();
};

lifeline.on('end', end);
lifeline.on('close', end);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, end);
child.on('exit', (code, signal) => process.exit(signal === null ? code : 1));
