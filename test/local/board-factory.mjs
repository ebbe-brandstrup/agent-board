import { chmod, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { openLocalBoard } from '../../src/local/adapter.mjs';
import { boardFolder } from '../../src/local/board-folder.mjs';
import { ownFoldersOf, writerInOwnFolders } from '../../src/local/board-folders.mjs';
import { commitOwnedRecord, readOwnedRecord } from '../../src/local/owned-record.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { writeInBoard } from '../../src/local/board-folders.mjs';
import { FORWARDER_LOG } from '../../src/local/forwarder-starter.mjs';
import { loadSqlite } from '../../src/local/sqlite.mjs';
import { afterAPass } from '../pass-marker.mjs';
import { runBoard, startSupervised, stopAll, valueOf } from '../run-board.mjs';
import { commandPath } from '../commands.mjs';
import { eventually } from '../watchdog.mjs';
import { systemTiming } from '../clock.mjs';
import { allEnded, boardProcesses, endBoardProcesses, signalAll } from './started-forwarders.mjs';

const { DatabaseSync } = await loadSqlite();

/** The wake interval of a case's board where the case gives none: short, so cases with several wakes stay quick. */
export const CASE_WAKE_INTERVAL_MS = 250;

/** Why the local board, run by one operating-system user, cannot refuse one member's caller posting as another. */
const ONE_USER = 'the local board refuses a caller posting as another member only where members run as distinct operating-system users, and this suite runs as one';

/** Why the cases of the local board do not run as root. */
const NOT_AS_ROOT = "the local board's cases keep a board's commands from starting forwarders by making its forwarders folder unwritable, and root writes in every folder whatever its mode, so they run as a user other than root";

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
 * - `portOf(member)` resolves to a port of the board, opened in this process as that member's own
 *   commands open it; on the local board, every member's is the same.
 * - `placeRecordText(member, text)` puts `text` where the board keeps the member's record, as a
 *   board written by an earlier version, or a damaged one, holds it.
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
 *   `killForwarders()` kills every one, leaving their records to lapse. Each of these, and
 *   `pauseForwarders()` and `forwarderPids()`, takes the forwarders a command started
 *   (`forwarderStarter`) as well as the ones `start()` did: those run in the board folder
 *   (`boardProcesses`), whether or not they hold the lease.
 * - `port(timing)` opens the board's port in this process, as a command run from `bin` opens it.
 *
 * A forwarder cannot run on this board, nor can a command start one, except between `start()` and
 * `stop()` or `killForwarders()`: the board's `forwarders` folder is not writable by its user at any
 * other time, so a forwarder is refused the lease and ends, as it does on a board whose folder its
 * user cannot write. A board's commands otherwise start a forwarder of their own, which these
 * cases would not tell from a lapsed one. Root writes in a folder whatever its mode, so the factory
 * refuses to make a board for root.
 *
 * `allowForwarders()` lets one run until the next `stop()`, for a case that runs `board forward` itself
 * or has a command start one.
 *
 * `close()` ends every process that runs in the board folder before it removes the folder, so none
 * is left running and none writes in it as it goes. A command still running then, such as a hook a
 * stand-in session ran, may ask for a forwarder at any point, so `close()` first removes the board's
 * configuration, which a forwarder started later reads and does not find, and closes the board
 * folder and its `forwarders` folder to writes, so no command can start a forwarder and none started
 * can take the lease; it ends the processes once a look finds none left, and only then opens the
 * folders to remove them.
 *
 * `leases` sets the board's lengths of time (`leases` in the configuration), such as `{ forwarder: 300 }`;
 * absent, the board's defaults.
 *
 * @returns {Promise<object>}
 * @throws {Error} run as root
 */
export async function newLocalBoard({ wakeInterval = CASE_WAKE_INTERVAL_MS, leases } = {}) {
  if (userInfo().uid === 0) throw new Error(NOT_AS_ROOT);
  const home = await mkdtemp(path.join(tmpdir(), 'board-contract-'));
  const folder = path.join(home, 'board');
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ adapter: 'local', folder, wakeInterval, leases }));
  const env = { ...process.env, BOARD_CONFIG: config };
  let forwarders = [];
  const startedOutput = path.join(folder, FORWARDER_LOG);
  const holders = new Set();
  const closing = new AbortController();
  const run = async (args, input) => valueOf(await runBoard(args, env, input));
  const forwardersFolder = boardFolder(folder).forwarders;
  const letForwardersRun = async (allowed) => {
    await mkdir(forwardersFolder, { recursive: true, mode: 0o755 });
    await chmod(forwardersFolder, allowed ? 0o755 : 0o555);
  };
  /** Keeps a command from starting a forwarder, which needs a file of its output in the board folder, and one already started from taking the lease. */
  const closeToNewForwarders = async () => {
    await letForwardersRun(false);
    await chmod(folder, 0o555);
  };
  await letForwardersRun(false);
  const board = {
    folder,
    envOf: () => env,
    run,
    runText: (args, input) => runBoard(args, env, input),
    as: () => ({ run }),
    portOf: async () => board.port(),
    placeRecordText: (member, text) => placedRecordText(folder, member, text),
    grant: (table, name = 'contract') => writeGrants(folder, name, table),
    writeGrantsText: (name, text) => writeInBoard(folder, path.join(folder, 'grants', `${name}.json`), text, systemTiming.clock.now),
    removeGrantsTable: (name) => rm(path.join(folder, 'grants', `${name}.json`)),
    allowForwarders: () => letForwardersRun(true),
    afterAPass: (marker) => afterAPass(board, marker),
    port: (timing = systemTiming) => openLocalBoard(folder, timing, { running: commandPath('board'), env }),
    start: async () => {
      await letForwardersRun(true);
      forwarders.push(await startForwarder(env, home, folder, closing.signal));
    },
    forwarderPids: async () => [...new Set([...forwarders.map(({ pid }) => pid), ...(await boardProcesses(folder))])],
    forwarderLines: () => linesOf(forwarders[0]?.output ?? startedOutput),
    forwarderLinesReader: () => {
      const output = forwarders[0]?.output ?? startedOutput;
      return () => linesOf(output);
    },
    holdDelivery: async () => {
      if ((await board.forwarderPids()).length === 0) throw new Error('holdDelivery needs a forwarder started, which makes the record');
      const holder = await recordHeldForWriting(boardFolder(folder).record, closing.signal);
      holders.add(holder);
      return async () => {
        if (holders.delete(holder)) letGo(holder);
      };
    },
    killForwarders: async () => {
      const started = await boardProcesses(folder);
      for (const forwarder of forwarders) {
        forwarder.kill('SIGKILL');
        await forwarder.stop();
      }
      forwarders = [];
      signalAll(started, 'SIGKILL');
      await allEnded(started);
      await letForwardersRun(false);
    },
    pauseForwarders: async () => {
      const paused = [...forwarders];
      for (const forwarder of paused) forwarder.kill('SIGSTOP');
      const started = await boardProcesses(folder);
      signalAll(started, 'SIGSTOP');
      return async () => {
        for (const forwarder of paused) forwarder.kill('SIGCONT');
        signalAll(started, 'SIGCONT');
      };
    },
    stop: async () => {
      const stopping = forwarders;
      forwarders = [];
      const started = await boardProcesses(folder);
      await stopAll(stopping);
      signalAll(started, 'SIGCONT');
      signalAll(started, 'SIGTERM');
      await allEnded(started);
      await letForwardersRun(false);
    },
    close: async () => {
      closing.abort();
      for (const holder of holders) letGo(holder);
      holders.clear();
      try {
        await rm(config, { force: true });
        await closeToNewForwarders();
        await stopAll(forwarders);
        forwarders = [];
        await endBoardProcesses(folder);
      } finally {
        await chmod(folder, 0o755);
        await letForwardersRun(true);
        await rm(home, { recursive: true, force: true });
      }
    },
  };
  return board;
}

newLocalBoard.capabilities = Object.freeze({ refusesImpersonation: ONE_USER, queuesReads: true });

/** What this board verifies a sender by, where its grants entry names an operating-system user and where it does not. */
newLocalBoard.verifiesSenders = Object.freeze({ withUser: 'os-user', withoutUser: 'grants-alone' });

/** A connection holding the record for writing, once no other connection does, or until `signal` aborts or the watchdog lapses. */
async function recordHeldForWriting(file, signal) {
  const holder = new DatabaseSync(file);
  try {
    await eventually(signal, () => heldNow(holder), Boolean, 'the record is held for writing, once no other connection holds it');
    return holder;
  } catch (error) {
    holder.close();
    throw error;
  }
}

/** @returns {boolean} whether `holder` now holds the record for writing; false while another connection does */
function heldNow(holder) {
  try {
    holder.exec('BEGIN IMMEDIATE');
    return true;
  } catch (error) {
    if (error?.errstr !== 'database is locked') throw error;
    return false;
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
async function startForwarder(env, home, folder, signal) {
  const output = path.join(home, `forwarder-${randomUUID()}.out`);
  const file = await open(output, 'w');
  const started = await startSupervised(process.execPath, [commandPath('board'), 'forward', '--watch', '20'], { env, stdio: ['ignore', file.fd, file.fd] });
  await file.close();
  try {
    await beganWith(output, started, { forwarding: folder }, signal);
  } catch (error) {
    await started.stop();
    throw error;
  }
  return { output, pid: started.pid, kill: started.kill, stop: started.stop };
}

/** Waits for the forwarder's first whole line, or for it to exit, and throws unless that line is `expected`. */
export async function beganWith(output, started, expected, signal) {
  const ended = () => started.supervisor.exitCode !== null || started.supervisor.signalCode !== null;
  const text = await eventually(signal, () => readFile(output, 'utf8'), (written) => written.includes('\n') || ended(), 'the forwarder says what it forwards, or exits');
  if (!text.includes('\n')) throw new Error(`the forwarder exited before it started: ${text}`);
  const [line] = text.split('\n');
  if (line !== JSON.stringify(expected)) throw new Error(`the forwarder began with ${line}, not ${JSON.stringify(expected)}`);
}

/** Commits `text` as the member's record on the version it is at, as one of the member's writers would. */
async function placedRecordText(folder, member, text) {
  const own = await ownFoldersOf(boardFolder(folder), MemberId.parse(member));
  const { version } = await readOwnedRecord(own.memberRecord);
  if (!(await commitOwnedRecord(writerInOwnFolders(own), own.memberRecord, version, text, systemTiming.clock.now))) throw new Error(`another write of ${member}'s record landed while its text was placed`);
}
