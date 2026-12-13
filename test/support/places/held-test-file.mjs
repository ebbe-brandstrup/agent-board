/**
 * A file of cases, as `node --test` runs one, whose case leaves behind two things that hold its
 * process: a timer that never fires, and a supervised child that its cleanup never stops, because
 * the cleanup throws first. It writes its own process id and the child's, as JSON, to the file
 * named by `HELD_TEST_FILE_PIDS`, so the case that runs it can see both end.
 *
 * It is not a test of its own: its name matches neither of the gates' patterns.
 */
import { writeFile } from 'node:fs/promises';
import { startSupervised } from './run-board.mjs';
import { afterEach, test } from '../values/watchdog.mjs';

let child;

afterEach(async () => {
  failBeforeStopping();
  await child.stop();
});

test('a case that starts a supervised child and a timer that never fires', async () => {
  child = await startSupervised(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] });
  await writeFile(process.env.HELD_TEST_FILE_PIDS, JSON.stringify({ file: process.pid, child: child.pid }));
  setTimeout(() => {}, 2 ** 31 - 1);
});

function failBeforeStopping() {
  throw new Error('this cleanup fails before it stops the child its case started');
}
