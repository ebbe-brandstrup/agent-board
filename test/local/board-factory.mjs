import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { boardFolder } from '../../src/local/board-folder.mjs';
import { writeInBoard } from '../../src/local/files.mjs';
import { loadSqlite } from '../../src/local/sqlite.mjs';

const { DatabaseSync } = await loadSqlite();

const BOARD = fileURLToPath(new URL('../../bin/board.mjs', import.meta.url));

/** Why the local board, run by one operating-system user, cannot refuse one member's caller posting as another. */
const ONE_USER = 'the local board refuses a caller posting as another member only where members run as distinct operating-system users, and this suite runs as one';

/**
 * A board factory for the contract cases: a local board in a fresh temporary folder, reached
 * through the `board` command with `BOARD_CONFIG` naming that folder, so no case touches the
 * machine's own board.
 *
 * - `run(args, { stdin })` runs `board` with no particular caller identity.
 * - `env` is the environment a member's own commands run with to reach this board, such as a
 *   receiver and a read door.
 * - `as(member)` is the caller of that member: its `run` runs `board` as that member's caller. The
 *   factory's `capabilities.refusesImpersonation` says whether its boards can refuse a member's
 *   caller posting as another member, with `capabilities.why` saying why not where they cannot.
 * - `holdDelivery()` keeps the board from deciding anything while its forwarders keep running and
 *   counting as running, by holding the record for writing, and resolves to a function that lets
 *   the board go on. It needs a forwarder started, which makes the record.
 * - `pauseForwarders()` stops every forwarder's process, so each stops deciding and stops renewing
 *   its forwarder record, and resolves to a function that resumes them.
 * - `start()` starts a forwarder (another one where one runs), `stop()` stops every one.
 *
 * @returns {Promise<object>}
 */
export async function newLocalBoard() {
  const home = await mkdtemp(path.join(tmpdir(), 'board-contract-'));
  const folder = path.join(home, 'board');
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ adapter: 'local', folder }));
  const env = { ...process.env, BOARD_CONFIG: config };
  let forwarders = [];
  const holders = new Set();
  const closing = new AbortController();
  const run = async (args, input) => valueOf(await runBoard(args, env, input));
  const board = {
    folder,
    env,
    run,
    runText: (args, input) => runBoard(args, env, input),
    as: () => ({ run }),
    grant: (table, name = 'contract') => writeGrants(folder, name, table),
    start: async () => {
      forwarders.push(await startForwarder(env, home, folder));
    },
    forwarderPids: () => forwarders.map(({ pid }) => pid),
    forwarderLines: () => linesOf(forwarders[0].output),
    forwarderLinesReader: () => {
      const { output } = forwarders[0];
      return () => linesOf(output);
    },
    holdDelivery: async () => {
      if (forwarders.length === 0) throw new Error('holdDelivery needs a forwarder started, which makes the record');
      const holder = await recordHeldForWriting(boardFolder(folder).record, closing.signal);
      holders.add(holder);
      return async () => {
        if (holders.delete(holder)) letGo(holder);
      };
    },
    pauseForwarders: async () => {
      const paused = [...forwarders];
      for (const forwarder of paused) process.kill(forwarder.pid, 'SIGSTOP');
      return async () => {
        for (const forwarder of paused) process.kill(forwarder.pid, 'SIGCONT');
      };
    },
    stop: async () => {
      for (const forwarder of forwarders) await forwarder.stop();
      forwarders = [];
    },
    close: async () => {
      closing.abort();
      for (const holder of holders) letGo(holder);
      holders.clear();
      await board.stop();
      await rm(home, { recursive: true, force: true });
    },
  };
  return board;
}

newLocalBoard.capabilities = Object.freeze({ refusesImpersonation: false, why: ONE_USER });

/** A connection holding the record for writing, once no other connection does, or until `signal` aborts. */
async function recordHeldForWriting(file, signal) {
  const holder = new DatabaseSync(file);
  for (;;) {
    try {
      holder.exec('BEGIN IMMEDIATE');
      return holder;
    } catch (error) {
      if (error?.errstr !== 'database is locked') throw error;
    }
    if (signal.aborted) {
      holder.close();
      signal.throwIfAborted();
    }
    await sleep(20);
  }
}

/** Ends the hold. It wrote nothing, so it rolls back, which unlike a commit cannot wait on another connection's read. */
function letGo(holder) {
  holder.exec('ROLLBACK');
  holder.close();
}

async function linesOf(output) {
  return (await readFile(output, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function runBoard(args, env, { stdin } = {}) {
  const child = spawn(process.execPath, [BOARD, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const [stdout, stderr] = [collect(child.stdout), collect(child.stderr)];
  child.stdin.end(stdin ?? '');
  const [status] = await once(child, 'close');
  return { status, stdout: await stdout, stderr: await stderr };
}

function valueOf({ status, stdout, stderr }) {
  try {
    return { status, value: JSON.parse(stdout) };
  } catch {
    throw new Error(`board printed no JSON value (exit ${status}): ${stdout}${stderr}`);
  }
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function writeGrants(folder, name, table) {
  await writeInBoard(folder, path.join(folder, 'grants', `${name}.json`), JSON.stringify(table));
}

/** Runs `board forward --watch` with its output in a file, so nothing waits on a pipe, and returns once it reports its folder; a forwarder that begins otherwise is killed. */
async function startForwarder(env, home, folder) {
  const output = path.join(home, `forwarder-${Date.now()}-${Math.random()}.out`);
  const file = await open(output, 'w');
  const child = spawn(process.execPath, [BOARD, 'forward', '--watch', '20'], { env, stdio: ['ignore', file.fd, file.fd] });
  await file.close();
  const exited = once(child, 'exit');
  try {
    await firstLine(output, child, { forwarding: folder });
  } catch (error) {
    child.kill('SIGKILL');
    await exited;
    throw error;
  }
  return {
    output,
    pid: child.pid,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGCONT');
        child.kill('SIGTERM');
      }
      return exited;
    },
  };
}

/**
 * Waits for the forwarder's first whole line, or for it to exit. The product promises no time for a
 * start, so a forwarder that never says anything is left to the test runner's timeout.
 */
async function firstLine(output, child, expected) {
  while (child.exitCode === null && child.signalCode === null) {
    const text = await readFile(output, 'utf8');
    if (text.includes('\n')) {
      const [line] = text.split('\n');
      if (line !== JSON.stringify(expected)) throw new Error(`the forwarder began with ${line}, not ${JSON.stringify(expected)}`);
      return;
    }
    await sleep(10);
  }
  throw new Error(`the forwarder exited before it started: ${await readFile(output, 'utf8')}`);
}

/**
 * Probes until a value holds, or until `signal` aborts. It has no limit of its own, since what it
 * waits for has no bound the product promises; the test's signal, which the runner aborts when the
 * test times out, ends the wait, so a value that never holds fails that test by name.
 *
 * @param {AbortSignal} signal the test's signal
 * @param {() => Promise<T>} probe
 * @param {(value: T) => boolean} holds
 * @returns {Promise<T>} the first probed value that holds
 * @throws {TypeError} where `signal` is not an `AbortSignal`; the signal's reason once it aborts
 * @template T
 */
export async function eventually(signal, probe, holds) {
  if (!(signal instanceof AbortSignal)) throw new TypeError("eventually takes the test's signal first, so the test's end stops it");
  for (;;) {
    signal.throwIfAborted();
    const value = await probe();
    if (holds(value)) return value;
    await sleep(20, undefined, { signal });
  }
}
