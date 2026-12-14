import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { allInTurn, isRunning, killIfStill, runProcess, startWatched } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { afterEach, beforeEach, describe, eventually, test, WATCHDOG_MS } from './support/values/watchdog.mjs';

const WATCHDOG = new URL('./support/values/watchdog.mjs', import.meta.url).href;
const RUN_BOARD = new URL('./support/places/run-board.mjs', import.meta.url).href;
const HARNESS_PROCESS = new URL('../src/harness-process.mjs', import.meta.url).href;
const CHILD_WATCHDOG_MS = 1_000;
/**
 * The watchdog of a file whose case starts a command before it is held. The file's case is ended at
 * four times its watchdog, and the command's watcher must say it runs within it, so this bounds how
 * long the case may take to start its command and record it: on a loaded machine that has taken
 * longer than `CHILD_WATCHDOG_MS` allows, and the case then ended before it wrote what it started.
 */
const STARTING_WATCHDOG_MS = 5_000;
const ENDED_BY_THE_WATCHDOG = /the watchdog ended this test file's process, still held \d+ ms after its cases ended, by: .*Timeout/;
const scratch = scratchFolders('board-test-file-ends-');

/**
 * What a file of cases writes the process ids it names with: each process with its start, as
 * `processIdentity` reads it, into the file beside `HELD_TEST_FILE_PIDS` (`startsOf`), then the ids
 * by name into `HELD_TEST_FILE_PIDS`, so the case that runs it can end what is left, and only
 * while each id is still the process recorded.
 */
const WRITING_PIDS = `
import { writeFileSync } from 'node:fs';
import { processIdentity } from ${JSON.stringify(HARNESS_PROCESS)};

async function writePids(pids) {
  const starts = await Promise.all(Object.values(pids).map(async (pid) => ({ pid, startedAt: (await processIdentity(pid))?.startedAt })));
  writeFileSync(process.env.HELD_TEST_FILE_PIDS + '.starts', JSON.stringify(starts));
  writeFileSync(process.env.HELD_TEST_FILE_PIDS, JSON.stringify(pids));
}
`;

/** The file beside a pids file that holds each process it names with its start. */
const startsOf = (pidsFile) => `${pidsFile}.starts`;

/** The start of a file of cases that writes its process id, so a run it outlives can end it. */
const RECORDING_ITS_PID = `${WRITING_PIDS}
import { test } from ${JSON.stringify(WATCHDOG)};

await writePids({ file: process.pid });
`;

/** A file whose one case passes and whose process nothing holds once it has. */
const CLEAN = `${RECORDING_ITS_PID}
test('a case that leaves nothing behind', () => {});
`;

/** A file whose one case passes, with no cleanup to fail, and leaves a timer that never fires holding its process. */
const HELD_AFTER_PASSING = `${RECORDING_ITS_PID}
test('a case that passes and leaves a timer behind', () => {
  setTimeout(() => {}, 2 ** 31 - 1);
});
`;

/**
 * A file whose case leaves behind two things that hold its process: a timer that never fires, and
 * a started child that its cleanup never stops, because the cleanup throws first. It writes its own
 * process id and the child's.
 */
const HELD_WITH_FAILED_CLEANUP = `${WRITING_PIDS}
import { startWatched } from ${JSON.stringify(RUN_BOARD)};
import { afterEach, test } from ${JSON.stringify(WATCHDOG)};

let child;

afterEach(async () => {
  failBeforeStopping();
  await child.stop();
});

test('a case that starts a child and a timer that never fires', async () => {
  child = await startWatched(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] });
  await writePids({ file: process.pid, child: child.pid });
  setTimeout(() => {}, 2 ** 31 - 1);
});

function failBeforeStopping() {
  throw new Error('this cleanup fails before it stops the child its case started');
}
`;

/** What each command `STARTING_THREE` starts runs first: it ignores SIGTERM and SIGHUP, as `board forward` and `nats-server` do not end on them. */
const IGNORING_TERM_AND_HUP = "process.on('SIGTERM', () => {}); process.on('SIGHUP', () => {});";

/**
 * A file whose one case starts three commands that ignore SIGTERM and SIGHUP, one waiting, one it
 * stops with SIGSTOP and one whose loop never yields, writes their process ids beside its own, and
 * then waits for ever, so the case that runs it can end it from outside.
 */
const STARTING_THREE = `${RECORDING_ITS_PID}
import { startWatched } from ${JSON.stringify(RUN_BOARD)};

test('a case that starts three commands and waits for ever', async () => {
  const started = (code) => startWatched(process.execPath, ['-e', ${JSON.stringify(IGNORING_TERM_AND_HUP)} + code], { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] });
  const [waiting, stopped, spinning] = [await started('setInterval(() => {}, 1 << 30)'), await started('setInterval(() => {}, 1 << 30)'), await started('for (;;);')];
  stopped.kill('SIGSTOP');
  await writePids({ file: process.pid, waiting: waiting.pid, stopped: stopped.pid, spinning: spinning.pid });
  await new Promise(() => {});
});
`;

/**
 * Runs `file` by `node --test` with no flag beside the reporter, as one file is run by hand, with
 * the watchdog set to `watchdogMs`. The runner marks the processes it starts as its own; the run is
 * made without that mark, so it runs as a runner of its own.
 */
function runAlone(file, pidsFile, watchdogMs = CHILD_WATCHDOG_MS) {
  const { NODE_TEST_CONTEXT: _runnersMark, ...env } = process.env;
  return runProcess(process.execPath, ['--test', '--test-reporter=tap', file], { env: { ...env, BOARD_TEST_WATCHDOG_MS: String(watchdogMs), HELD_TEST_FILE_PIDS: pidsFile } });
}

/**
 * Starts `file` by `node --test` as `runAlone` runs it, but in a process group of its own, as a shell
 * with job control starts a job; stops the run once the case `t` ends; and returns once the file has
 * written the process ids of the commands it started, with them and the run's process group.
 */
async function startedAlone(t, file, pidsFile) {
  const { NODE_TEST_CONTEXT: _runnersMark, ...env } = process.env;
  const run = await startWatched('/bin/sh', ['-c', 'set -m; "$@" & wait $!', 'sh', process.execPath, '--test', '--test-reporter=tap', file], { env: { ...env, HELD_TEST_FILE_PIDS: pidsFile }, stdio: ['ignore', 'ignore', 'ignore'] });
  t.after(() => run.stop());
  const pids = await eventually(t.signal, () => pidsIn(pidsFile).catch(() => ({})), (written) => written.spinning !== undefined, 'the file writes the process ids of the commands it started');
  const [group, own] = [await groupOf(pids.file), await groupOf(process.pid)];
  if (group === own) throw new Error(`the run's process group ${group} is this test's own, so hanging it up would end this test too`);
  return { pids, group };
}

/** @returns {Promise<number>} the process group of process `pid`, as `ps` lists it */
async function groupOf(pid) {
  const { status, stdout } = await runProcess('ps', ['-o', 'pgid=', '-p', String(pid)], { env: process.env });
  const group = Number(stdout);
  if (status !== 0 || !Number.isInteger(group) || group <= 0) throw new Error(`ps gave no process group for ${pid} (exit ${status}): ${JSON.stringify(stdout)}`);
  return group;
}

/** Resolves once each command `STARTING_THREE` started has ended. */
async function everyCommandEnded(signal, pids) {
  for (const name of ['waiting', 'stopped', 'spinning']) {
    await eventually(signal, () => isRunning(pids[name]), (running) => !running, `the ${name} command ${pids[name]} has ended`);
  }
}

async function written(folder, name, text) {
  const file = path.join(folder, name);
  await writeFile(file, text);
  return file;
}

async function pidsIn(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

describe('a test file run by `node --test`', () => {
  let folder;
  let pidsFile;
  beforeEach(async () => {
    folder = await scratch();
    pidsFile = path.join(folder, 'pids.json');
  });
  afterEach(async () => {
    const left = await pidsIn(startsOf(pidsFile)).catch(() => []);
    await allInTurn(left.map((started) => () => killIfStill(started)));
  });

  test('ends at the watchdog when a timer and a started child its failed cleanup never stopped still hold it, and the child ends with it', async (t) => {
    const { status, stdout, stderr } = await runAlone(await written(folder, 'held-with-failed-cleanup.mjs', HELD_WITH_FAILED_CLEANUP), pidsFile, STARTING_WATCHDOG_MS);
    assert.match(stdout, /failureType: 'hookFailed'/, "the file's case ran to its end, having started its child and recorded it, and only its cleanup failed");
    const { child } = await pidsIn(pidsFile);
    assert.equal(status, 1, stdout);
    assert.match(stdout, /this cleanup fails before it stops the child its case started/);
    assert.match(`${stdout}${stderr}`, ENDED_BY_THE_WATCHDOG);
    await eventually(t.signal, () => isRunning(child), (running) => !running, `the started child ${child} has ended`);
  });

  test('killed from outside with SIGKILL, ends every command its case started with it, each ignoring SIGTERM, one stopped with SIGSTOP and one whose loop never yields among them', async (t) => {
    const { pids } = await startedAlone(t, await written(folder, 'starting-three.mjs', STARTING_THREE), pidsFile);
    process.kill(pids.file, 'SIGKILL');
    await everyCommandEnded(t.signal, pids);
  });

  test('hung up with its whole process group, as a terminal that closes hangs up its job, ends every command its case started, each ignoring SIGHUP', async (t) => {
    const { pids, group } = await startedAlone(t, await written(folder, 'starting-three.mjs', STARTING_THREE), pidsFile);
    process.kill(-group, 'SIGHUP');
    await everyCommandEnded(t.signal, pids);
  });

  test('fails, ended at the watchdog, when its cases all pass but something they left still holds it', async () => {
    const { status, stdout, stderr } = await runAlone(await written(folder, 'held.mjs', HELD_AFTER_PASSING), pidsFile);
    assert.match(stdout, /^ok \d+ - a case that passes and leaves a timer behind$/m);
    assert.match(`${stdout}${stderr}`, ENDED_BY_THE_WATCHDOG);
    assert.equal(status, 1, `${stdout}${stderr}`);
  });

  /*
   * The file's watchdog is ten times this file's, so where anything waited on it, this file's wait
   * for the run to end would fail first.
   */
  test('ends within the watchdog once its cases have ended, passing, when nothing holds it', async () => {
    const { status, stdout, stderr } = await runAlone(await written(folder, 'clean.mjs', CLEAN), pidsFile, 10 * WATCHDOG_MS);
    assert.equal(status, 0, `${stdout}${stderr}`);
    assert.match(stdout, /^ok \d+ - a case that leaves nothing behind$/m);
    assert.doesNotMatch(`${stdout}${stderr}`, /the watchdog ended/);
  });
});

describe('a command a test starts', () => {
  test("runs as the test's own child, with no process between them, under the process id it was started with", async () => {
    const started = await startWatched(process.execPath, ['-e', 'process.stdout.write(`${process.pid} ${process.ppid}\\n`); setInterval(() => {}, 1 << 30)'], { env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      const [said] = await once(started.child.stdout, 'data');
      assert.deepEqual(String(said).trim().split(' ').map(Number), [started.pid, process.pid]);
    } finally {
      await started.stop();
    }
  });

  test('that cannot be run, not found or not executable, ends with the exit status 126 or 127 a shell gives it, with the reason on standard error', async () => {
    const notRunnable = await written(await scratch(), 'not-runnable', 'echo never\n');
    const [missing, refused] = [await runProcess(path.join(await scratch(), 'missing'), [], { env: process.env }), await runProcess(notRunnable, [], { env: process.env })];
    const cannotRun = ({ status, stderr }) => [126, 127].includes(status) && stderr !== '';
    assert.deepEqual([cannotRun(missing), cannotRun(refused)], [true, true], JSON.stringify([missing, refused]));
  });

  test('run to its end, answers with its own exit status, or with the signal that ended it', async () => {
    const ended = (code) => runProcess(process.execPath, ['-e', code], { env: process.env });
    const [exited, killed] = [await ended('process.exitCode = 3'), await ended("process.kill(process.pid, 'SIGTERM')")];
    assert.deepEqual([exited.status, exited.signal, killed.status, killed.signal], [3, null, null, 'SIGTERM']);
  });

  test('run to its end, answers with all it printed, though it ends before its watcher has said it runs', async () => {
    const printed = await Promise.all(Array.from({ length: 10 }, () => runProcess('/bin/echo', ['printed'], { env: process.env })));
    assert.deepEqual(printed.map(({ stdout }) => stdout), Array(10).fill('printed\n'));
  });
});
