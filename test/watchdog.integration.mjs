import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, test } from './support/values/watchdog.mjs';

const WATCHDOG = new URL('./support/values/watchdog.mjs', import.meta.url).href;
const FIXTURE_RUN_MS = 60_000;

/**
 * A file of cases, as `node --test` runs one, that waits on an outcome which never comes and hangs
 * outside any wait while it holds a server open, which its teardown closes, as a case's teardown
 * stops what it started.
 */
const NEVER = `
import net from 'node:net';
import { afterEach, eventually, test } from ${JSON.stringify(WATCHDOG)};

let server;
afterEach(() => server?.close());

test('an outcome that never comes', async (t) => {
  await eventually(t.signal, async () => 'not yet', (value) => value === 'there', 'the marker appears');
});

test('a hang outside any wait', async () => {
  server = net.createServer().listen(0);
  await new Promise(() => {});
});
`;

/**
 * A file of cases, as `node --test` runs one, that declares one more case after its cases have
 * ended, as a top-level `await` that follows a case already declared lets a file do.
 */
const LATE = `
import { after, test } from ${JSON.stringify(WATCHDOG)};

let ended;
const casesEnded = new Promise((resolve) => { ended = resolve; });
after(() => ended());

test('a case declared before the first await', () => {});

await casesEnded;
test('a case declared once the cases have ended', () => {});
`;

/**
 * A file of cases, as `node --test` runs one, whose suite's teardown fails after its one case has
 * passed, as a flow's teardown fails when something it started is still running.
 */
const FAILED_TEARDOWN = `
import { after, describe, test } from ${JSON.stringify(WATCHDOG)};

describe('a suite', () => {
  after(() => { throw new Error('its teardown found something still running'); });
  test('a case that passes', () => {});
});
`;

/**
 * A file of cases, as `node --test` runs one, in which the first cleanup of a case, of a suite and of
 * the file each fails, with another registered after it that says it ran.
 */
const FAILING_CLEANUPS = `
import { after, describe, test } from ${JSON.stringify(WATCHDOG)};

const failing = (whose) => () => { throw new Error('the first cleanup of ' + whose + ' fails'); };
const saying = (whose) => () => { console.log('the second cleanup of ' + whose + ' ran'); };
const registered = (register, whose) => { register(failing(whose)); register(saying(whose)); };

registered(after, 'the file');
describe('a suite', () => {
  registered(after, 'the suite');
  test('a case', (t) => registered((cleanup) => t.after(cleanup), 'the case'));
});
`;

/**
 * The file's run by `node --test` with no flag beside the reporter, as one file is run by hand, with
 * the watchdog lowered to `ms`. The runner marks the processes it starts as its own; the run is made
 * without that mark, so it runs as a runner of its own. The run is killed after `FIXTURE_RUN_MS`, a
 * bound of its own: the limits under test cannot be what ends a run that shows they do not hold.
 */
async function runAlone(file, ms) {
  const { NODE_TEST_CONTEXT: _runnersMark, ...env } = process.env;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['--test', '--test-reporter=tap', file], { env: { ...env, BOARD_TEST_WATCHDOG_MS: String(ms) }, timeout: FIXTURE_RUN_MS });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.code, stdout: error.stdout };
  }
}

describe('the watchdog', () => {
  let folder;
  beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), 'board-watchdog-')); });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  test('a file run alone fails a wait whose outcome never comes by naming what it waited for, and ends a case that hangs outside any wait', async () => {
    const file = path.join(folder, 'never.test.mjs');
    await writeFile(file, NEVER);
    const { code, stdout } = await runAlone(file, 300);
    assert.equal(code, 1, stdout);
    assert.match(stdout, /not ok \d+ - an outcome that never comes[\s\S]*this did not happen within the watchdog's 300 ms: the marker appears; the last value probed was "not yet"/);
    assert.match(stdout, /not ok \d+ - a hang outside any wait[\s\S]*test timed out after 1200ms/);
  });

  test("a case declared once the file's cases have ended is refused, failing the file", async () => {
    const file = path.join(folder, 'late.test.mjs');
    await writeFile(file, LATE);
    const { code, stdout } = await runAlone(file, 300);
    assert.equal(code, 1, stdout);
    assert.match(stdout, /a case or hook was declared after the file's cases had ended; declare every case before any top-level `await` that follows one/);
    assert.doesNotMatch(stdout, /ok \d+ - a case declared once the cases have ended/);
  });

  test("a suite's teardown that fails fails the file, though every case passed", async () => {
    const file = path.join(folder, 'teardown.test.mjs');
    await writeFile(file, FAILED_TEARDOWN);
    const { code, stdout } = await runAlone(file, 300);
    assert.equal(code, 1, stdout);
    assert.match(stdout, /its teardown found something still running/);
  });

  test('every cleanup of a case, of a suite and of the file runs though the one before it fails, and each failure is reported', async () => {
    const file = path.join(folder, 'cleanups.test.mjs');
    await writeFile(file, FAILING_CLEANUPS);
    const { code, stdout } = await runAlone(file, 300);
    assert.equal(code, 1, stdout);
    for (const whose of ['the case', 'the suite', 'the file']) {
      assert.match(stdout, new RegExp(`the first cleanup of ${whose} fails`));
      assert.match(stdout, new RegExp(`the second cleanup of ${whose} ran`));
    }
  });
});
