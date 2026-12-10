/**
 * Runs a command a test started, such as a forwarder, a watching recorder or a NATS server, and
 * ends it with its test.
 *
 * The test holds the other end of this process's file descriptor 3, its lifeline, on which this
 * process reports the command's process id. When that end closes, as it does when the test's file
 * ends, crashes or is killed from outside, this process kills the command with SIGKILL, which ends
 * it even where a test has stopped it with SIGSTOP; it does the same when it is itself asked to end
 * by SIGTERM, SIGINT or SIGHUP. It exits as the command did, so the test reads the command's own
 * exit from it. No test stops this process, so it always hears the end; a test that wants the
 * command to end gracefully signals the command itself, by the process id this process reported.
 *
 * Usage: node supervisor.mjs <command> [arguments...]
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import { constants } from 'node:os';

const ENDING_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit' });
const lifeline = new net.Socket({ fd: 3, readable: true, writable: true });
const endTheCommand = () => child.kill('SIGKILL');

lifeline.on('error', () => {});
lifeline.on('close', endTheCommand);
for (const signal of ENDING_SIGNALS) process.on(signal, endTheCommand);
child.on('spawn', () => lifeline.write(`${child.pid}\n`));
child.on('error', (error) => {
  process.stderr.write(`the supervisor could not start ${command}: ${error.message}\n`);
  process.exit(127);
});
child.on('exit', exitAs);

/** Ends this process as the command ended: with its exit code, or by the signal that ended it. */
function exitAs(code, signal) {
  if (signal === null) process.exit(code);
  for (const each of ENDING_SIGNALS) process.removeAllListeners(each);
  process.kill(process.pid, signal);
  process.exit(128 + constants.signals[signal]);
}
