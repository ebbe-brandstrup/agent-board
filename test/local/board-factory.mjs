import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { boardFolder } from '../../src/local/board-folder.mjs';
import { writeInBoard } from '../../src/local/board-folders.mjs';
import { loadSqlite } from '../../src/local/sqlite.mjs';
import { afterAPass } from '../pass-marker.mjs';
import { runBoard, startSupervised, stopAll, valueOf } from '../run-board.mjs';
import { systemTiming } from '../clock.mjs';

const { DatabaseSync } = await loadSqlite();

/** The wake interval of a case's board where the case gives none: short, so cases with several wakes stay quick. */
export const CASE_WAKE_INTERVAL_MS = 250;

/** Why the local board, run by one operating-system user, cannot refuse one member's caller posting as another. */
const ONE_USER = 'the local board refuses a caller posting as another member only where members run as distinct operating-system users, and this suite runs as one';

/**
 * A board factory for the contract cases: a local board in a fresh temporary folder, reached
 * through the `board` command with `BOARD_CONFIG` naming that folder, so no case touches the
 * machine's own board. Its configuration sets the wake interval a case gives, and
 * `CASE_WAKE_INTERVAL_MS` otherwise, so a case's sessions are woken one after another without waiting
 * out the board's default.
 *
 * - `run(args, { stdin })` runs `board` with no particular caller identity.
 * - `grant(table, name?)` writes a grants table as JSON, `writeGrantsText(name, text)` writes a
 *   table's text as it is given, and `removeGrantsTable(name)` removes one.
 * - `envOf(member)` is the environment that member's own commands run with to reach this board,
 *   such as its receiver and its read door; on the local board, every member's is the same.
 * - `as(member)` is the caller of that member: its `run` runs `board` as that member's caller.
 * - The factory's `capabilities` name what only some boards do, each `true` where its boards do it
 *   and otherwise the reason they do not: `refusesImpersonation`, refusing a member's caller posting
 *   as another member, and `queuesReads`, taking a read while the board can record nothing and
 *   recording it later.
 * - `holdDelivery()` keeps the board from deciding anything while its forwarders keep running and
 *   counting as running, by holding the record for writing, and resolves to a function that lets
 *   the board go on. It needs a forwarder started, which makes the record.
 * - `pauseForwarders()` stops every forwarder's process, so each stops deciding and stops renewing
 *   its forwarder record, and resolves to a function that resumes them.
 * - `start()` starts a forwarder (another one where one runs), `stop()` stops every one, and
 *   `killForwarders()` kills every one, leaving their records to lapse.
 *
 * `leases` sets the board's lengths of time (`leases` in the configuration), such as `{ forwarder: 300 }`;
 * absent, the board's defaults.
 *
 * @returns {Promise<object>}
 */
export async function newLocalBoard({ wakeInterval = CASE_WAKE_INTERVAL_MS, leases } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'board-contract-'));
  const folder = path.join(home, 'board');
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ adapter: 'local', folder, wakeInterval, leases }));
  const env = { ...process.env, BOARD_CONFIG: config };
  let forwarders = [];
  const holders = new Set();
  const closing = new AbortController();
  const run = async (args, input) => valueOf(await runBoard(args, env, input));
  const board = {
    folder,
    envOf: () => env,
    run,
    runText: (args, input) => runBoard(args, env, input),
    as: () => ({ run }),
    grant: (table, name = 'contract') => writeGrants(folder, name, table),
    writeGrantsText: (name, text) => writeInBoard(folder, path.join(folder, 'grants', `${name}.json`), text, systemTiming.clock.now),
    removeGrantsTable: (name) => rm(path.join(folder, 'grants', `${name}.json`)),
    afterAPass: (marker) => afterAPass(board, marker),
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
    killForwarders: async () => {
      for (const forwarder of forwarders) {
        process.kill(forwarder.pid, 'SIGKILL');
        await forwarder.stop();
      }
      forwarders = [];
    },
    pauseForwarders: async () => {
      const paused = [...forwarders];
      for (const forwarder of paused) process.kill(forwarder.pid, 'SIGSTOP');
      return async () => {
        for (const forwarder of paused) process.kill(forwarder.pid, 'SIGCONT');
      };
    },
    stop: async () => {
      const stopping = forwarders;
      forwarders = [];
      await stopAll(stopping);
    },
    close: async () => {
      closing.abort();
      for (const holder of holders) letGo(holder);
      holders.clear();
      try {
        await board.stop();
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  };
  return board;
}

newLocalBoard.capabilities = Object.freeze({ refusesImpersonation: ONE_USER, queuesReads: true });

/** What this board verifies a sender by, where its grants entry names an operating-system user and where it does not. */
newLocalBoard.verifiesSenders = Object.freeze({ withUser: 'os-user', withoutUser: 'grants-alone' });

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

async function writeGrants(folder, name, table) {
  await writeInBoard(folder, path.join(folder, 'grants', `${name}.json`), JSON.stringify(table), systemTiming.clock.now);
}

/** Runs `board forward --watch` with its output in a file, so nothing waits on a pipe, and returns once it reports its folder; a forwarder that begins otherwise is killed. */
async function startForwarder(env, home, folder) {
  const output = path.join(home, `forwarder-${Date.now()}-${Math.random()}.out`);
  const file = await open(output, 'w');
  const started = await startSupervised('board', ['forward', '--watch', '20'], { env, stdio: ['ignore', file.fd, file.fd] });
  await file.close();
  try {
    await firstLine(output, started.supervisor, { forwarding: folder });
  } catch (error) {
    await started.stop();
    throw error;
  }
  return { output, pid: started.pid, stop: started.stop };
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
 * @param {string} [what] what the wait is for, as the failure names it; the source of `holds` where absent
 * @returns {Promise<T>} the first probed value that holds
 * @throws {TypeError} where `signal` is not an `AbortSignal`
 * @throws {Error} naming `what` and the last value probed, once `signal` aborts
 * @template T
 */
export async function eventually(signal, probe, holds, what = holds.toString()) {
  if (!(signal instanceof AbortSignal)) throw new TypeError("eventually takes the test's signal first, so the test's end stops it");
  let last;
  try {
    for (;;) {
      signal.throwIfAborted();
      last = await probe();
      if (holds(last)) return last;
      await sleep(20, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    throw new Error(`the case ended before this held: ${what}; the last value probed was ${JSON.stringify(last)}`, { cause: error });
  }
}
