import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allInTurn, runProcess } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { afterEach, beforeEach, describe, eventually, test, WATCHDOG_MS } from './support/values/watchdog.mjs';

const WATCHDOG = new URL('./support/values/watchdog.mjs', import.meta.url).href;
const HELD_TEST_FILE = fileURLToPath(new URL('./support/places/held-test-file.mjs', import.meta.url));
const CHILD_WATCHDOG_MS = 1_000;
const ENDED_BY_THE_WATCHDOG = /the watchdog ended this test file's process, still held \d+ ms after its cases ended, by: .*Timeout/;
const scratch = scratchFolders('board-test-file-ends-');

/** The start of a file of cases that writes its process id to the file `HELD_TEST_FILE_PIDS` names, so a run it outlives can end it. */
const RECORDING_ITS_PID = `
import { writeFileSync } from 'node:fs';
import { test } from ${JSON.stringify(WATCHDOG)};

writeFileSync(process.env.HELD_TEST_FILE_PIDS, JSON.stringify({ file: process.pid }));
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
 * Runs `file` by `node --test` with no flag beside the reporter, as one file is run by hand, with
 * the watchdog set to `watchdogMs`. The runner marks the processes it starts as its own; the run is
 * made without that mark, so it runs as a runner of its own.
 */
function runAlone(file, pidsFile, watchdogMs = CHILD_WATCHDOG_MS) {
  const { NODE_TEST_CONTEXT: _runnersMark, ...env } = process.env;
  return runProcess(process.execPath, ['--test', '--test-reporter=tap', file], { env: { ...env, BOARD_TEST_WATCHDOG_MS: String(watchdogMs), HELD_TEST_FILE_PIDS: pidsFile } });
}

async function written(folder, name, text) {
  const file = path.join(folder, name);
  await writeFile(file, text);
  return file;
}

async function pidsIn(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

/** Whether process `pid` still runs, as a signal 0 to it tells. */
function runs(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

function killIfRunning(pid) {
  if (runs(pid)) process.kill(pid, 'SIGKILL');
}

describe('a test file run by `node --test`', () => {
  let folder;
  let pidsFile;
  beforeEach(async () => {
    folder = await scratch();
    pidsFile = path.join(folder, 'pids.json');
  });
  afterEach(async () => {
    const left = await pidsIn(pidsFile).catch(() => ({}));
    await allInTurn(Object.values(left).map((pid) => () => killIfRunning(pid)));
  });

  test('ends at the watchdog when a timer and a supervised child its failed cleanup never stopped still hold it, and the child ends with it', async (t) => {
    const { status, stdout, stderr } = await runAlone(HELD_TEST_FILE, pidsFile);
    const { child } = await pidsIn(pidsFile);
    assert.equal(status, 1, stdout);
    assert.match(stdout, /this cleanup fails before it stops the child its case started/);
    assert.match(`${stdout}${stderr}`, ENDED_BY_THE_WATCHDOG);
    await eventually(t.signal, () => runs(child), (running) => !running, `the supervised child ${child} has ended`);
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
