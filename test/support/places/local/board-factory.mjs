import { chmod, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { ownFoldersOf, writerInOwnFolders } from '../../../../src/local/board-folders.mjs';
import { writeInBoard } from './board-writes.mjs';
import { boardFolderInThisForm } from '../../../../src/local/folder-opening.mjs';
import { openLocalBoard } from '../../../../src/local/adapter.mjs';
import { FORWARDER_LOG } from '../../../../src/local/forwarder-starter.mjs';
import { linesSaid } from './forwarder-output.mjs';
import { commitOwnedRecord, readOwnedRecord } from '../../../../src/local/owned-record.mjs';
import { loadSqlite } from '../../../../src/local/sqlite.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { SessionId } from '../../../../src/session-id.mjs';
import { handedTo } from '../../../../src/wake-record.mjs';
import { wakeRecordAsRead } from '../../../../src/local/wake-records.mjs';
import { afterAPass } from '../pass-marker.mjs';
import { beganWith, CASE_WAKE_INTERVAL_MS } from '../case-boards.mjs';
import { allInTurn, runBoard, startWatched, stopAll, valueOf } from '../run-board.mjs';
import { commandPath } from '../commands.mjs';
import { eventually } from '../../values/watchdog.mjs';
import { systemTiming } from '../../values/clock.mjs';
import { envOver } from '../../values/command-env.mjs';
import { memberRecordOf } from './decided-records.mjs';
import { timingOf } from '../../../../src/timing.mjs';
import { lapseForwarderLease } from './forwarder-liveness.mjs';
import { allEnded, boardProcesses, endBoardProcesses, signalAll } from './started-forwarders.mjs';

const { DatabaseSync } = await loadSqlite();

/** Why the local board, run by one operating-system user, cannot refuse one member's caller acting as another. */
const ONE_USER = "the local board refuses a member's caller acting as another member, whether posting as it or committing or reading its wake, only where members run as distinct operating-system users, and these cases run as one";

/** Why the cases of the local board do not run as root. */
const NOT_AS_ROOT = "the local board's cases keep a forwarder started as a case ends from writing in its board by closing the board's folders to writes, and root writes in every folder whatever its mode, so they run as a user other than root";

/** The fixture a case board's commands load, which ends a forwarder started while forwarders may not run. */
const NO_FORWARDER = new URL('./no-forwarder.mjs', import.meta.url).href;

/** The environment `base` with `no-forwarder.mjs` loaded, so a `board forward` process ends at once while the file `gate` is there. */
const noForwarderOver = (base, gate) => envOver(base, { BOARD_FORWARDERS_CLOSED: gate, NODE_OPTIONS: `--import=${NO_FORWARDER}` });

/**
 * The environment `base` for the commands of a board a case makes itself, under which no forwarder
 * runs: each forwarder a command starts ends at once, before it says anything, as on a case board
 * (`newLocalBoard`) while forwarders may not run.
 *
 * @param {Record<string, string | undefined>} base the commands' environment otherwise
 * @param {string} scratch a folder of the case's, where the file that keeps forwarders from running is made
 */
export async function withNoForwarder(base, scratch) {
  const gate = path.join(scratch, 'forwarders-closed');
  await writeFile(gate, '');
  return noForwarderOver(base, gate);
}

/**
 * A local board for a case, in a fresh temporary folder made a board as a first command makes it,
 * named this build's form, and reached through the `board` command with
 * `BOARD_CONFIG` naming that folder, so no case touches the machine's own board. Its configuration
 * sets the wake interval a case gives, and `CASE_WAKE_INTERVAL_MS` otherwise, so a case's sessions
 * are woken one after another without waiting out the board's default.
 *
 * - `run(args, { stdin })` runs `board` with no particular caller identity.
 * - `grant(table, name?)` writes a grants table as JSON, `writeGrantsText(name, text)` writes a
 *   table's text as it is given, and `removeGrantsTable(name)` removes one.
 * - `envOf(member)` is the environment that member's own commands run with to reach this board,
 *   such as its receiver and its read door; on the local board, every member's is the same.
 * - `as(member)` is the caller of that member: its `run` runs `board` as that member's caller.
 * - `placeRecordText(member, text)` puts `text` where the board keeps the member's record, as a
 *   board written by an earlier version, or a damaged one, holds it.
 * - The factory's `capabilities` name what only some boards do, each `true` where its boards do it
 *   and otherwise the reason they do not: `refusesImpersonation`, refusing a member's caller acting
 *   as another member, such as posting as it or committing or reading its wake; and
 *   `refusesListenOutsideGrants`, refusing a listen by a member the grants no longer define.
 * - `holdDelivery({ against }?)` keeps the board from deciding anything while its forwarders keep
 *   running and counting as running, by holding the record against their writing (`IMMEDIATE`, the
 *   default) or their reading too (`EXCLUSIVE`), and resolves to a function that lets the board go
 *   on. It needs a forwarder started, which makes the record.
 * - `pauseForwarders()` stops every forwarder's process, so each stops deciding and stops renewing
 *   its forwarder record, and resolves to a function that resumes them.
 * - `lapseForwarderLease()` has the lease of a stopped or killed forwarder lapse now.
 * - `start()` starts a forwarder (another one where one runs), `stop()` stops every one, and
 *   `killForwarders()` kills every one, leaving its lease as it stands. Each of these, and
 *   `pauseForwarders()` and `forwarderPids()`, takes the forwarders a command started
 *   (`forwarderStarter`) as well as the ones `start()` did: those run in the board folder
 *   (`boardProcesses`), whether or not they hold the lease.
 * - `port(timing)` opens the board's port in this process, as a command run from `bin` opens it, on the
 *   machine's clock with the board's own leases where the case gives no timing.
 * - `present(member)` resolves to whether `member` is present, as the board's port answers `present`, and
 *   `memberRecord(member)` to the member's record, as it answers `memberRecord`: one port the board
 *   opens in this process once and asks for every member, as every member's commands on this board
 *   run as one.
 *   A case waits for a member's presence by asking this again, since the board signals no change of
 *   presence, and a watch on the folder that holds it, on macOS's FSEvents, starts late enough to
 *   miss the write; each ask goes through the port in this process, so it starts no process.
 * - `handedTo(member, session)` resolves to the ids of the messages the member's wake record holds as
 *   handed to the current run of `session`. The record drops a message at its next change once the
 *   board holds its read, so a case reads this only while the message is unread.
 *
 * Forwarders may run on this board only between `allowForwarders()` or `start()` and the next
 * `stop()` or `killForwarders()`. At any other time a forwarder the board's commands start ends
 * before it says anything, as the commands load `no-forwarder.mjs`, so the command answers that no
 * forwarder could be had, as on a board where none can be. A board's commands otherwise start a
 * forwarder of their own, which these cases would not tell from a lapsed one. A case that loads a
 * fixture of its own into the board's commands sets it over `envOf()` with `envOver`, which keeps
 * this one loaded. `stop()` and `killForwarders()` close the board to new forwarders before they look for the
 * running ones, so one a waiting command starts meanwhile is either found or ends by itself.
 * `allowForwarders()` is for a case that runs `board forward` itself or has a
 * command start one.
 *
 * `close()` closes the board's folders to writes, and root writes in a folder whatever its mode, so
 * the factory refuses to make a board for root.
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
 * absent, the board's defaults. `setLeases(leases)` gives the configuration others in their place, which each
 * command, forwarder and port opened from then on reads, and one that runs already does not.
 * A case about a forwarder a command starts, or one that stops, gives `LAPSES_ONLY_WHEN_TOLD`, and has the
 * lease lapse with `lapseForwarderLease()` once it has seen the forwarder stopped.
 *
 * @returns {Promise<object>}
 * @throws {Error} run as root
 */
export async function newLocalBoard({ wakeInterval = CASE_WAKE_INTERVAL_MS, leases } = {}) {
  if (userInfo().uid === 0) throw new Error(NOT_AS_ROOT);
  const home = await mkdtemp(path.join(tmpdir(), 'board-local-'));
  const folder = path.join(home, 'board');
  const config = path.join(home, 'config.json');
  let given;
  const setLeases = (lengths) => {
    given = lengths;
    return writeFile(config, JSON.stringify({ adapter: 'local', folder, wakeInterval, leases: lengths }));
  };
  await setLeases(leases);
  const forwardersClosed = path.join(home, 'forwarders-closed');
  const env = noForwarderOver(envOver(process.env, { BOARD_CONFIG: config, BOARD_STATE: path.join(home, 'state') }), forwardersClosed);
  let forwarders = [];
  const startedOutput = path.join(folder, FORWARDER_LOG);
  const holders = new Set();
  const closing = new AbortController();
  const run = async (args, input) => valueOf(await runBoard(args, env, input));
  const forwardersFolder = boardFolder(folder).forwarders;
  let presencePort;
  /** Lets a forwarder start, or has every one started end at once (`no-forwarder.mjs`). */
  const letForwardersRun = async (allowed) => {
    if (allowed) await rm(forwardersClosed, { force: true });
    else await writeFile(forwardersClosed, '');
  };
  /** Keeps a command from starting a forwarder, which needs a file of its output in the board folder, and one already started from taking the lease. */
  const closeToNewForwarders = async () => {
    await letForwardersRun(false);
    await mkdir(forwardersFolder, { recursive: true, mode: 0o755 });
    await chmod(forwardersFolder, 0o555);
    await chmod(folder, 0o555);
  };
  await boardFolderInThisForm(folder, systemTiming.clock.now);
  await letForwardersRun(false);
  const board = {
    folder,
    envOf: () => env,
    setLeases,
    run,
    runText: (args, input) => runBoard(args, env, input),
    as: () => ({ run }),
    placeRecordText: (member, text) => placedRecordText(folder, member, text),
    grant: (table, name = 'members') => writeGrants(folder, name, table),
    writeGrantsText: (name, text) => writeInBoard(folder, path.join(folder, 'grants', `${name}.json`), text, systemTiming.clock.now),
    removeGrantsTable: (name) => rm(path.join(folder, 'grants', `${name}.json`)),
    allowForwarders: () => letForwardersRun(true),
    afterAPass: (marker) => afterAPass(board, marker),
    port: (timing = timingOf(given, systemTiming.clock)) => openLocalBoard(folder, timing, { running: commandPath('board'), env }).port,
    present: async (member) => (await (presencePort ??= board.port()).present(MemberId.parse(member))).present,
    memberRecord: (member) => memberRecordOf(folder, MemberId.parse(member)),
    handedTo: async (member, session) => {
      const read = await wakeRecordAsRead(boardFolder(folder), MemberId.parse(member));
      if ('unreadable' in read) throw new Error(`${member}'s wake record cannot be read: ${read.unreadable}`);
      return [...handedTo(read.record, SessionId.parse(session))];
    },
    start: async () => {
      await letForwardersRun(true);
      forwarders.push(await startForwarder(env, home, folder, closing.signal));
    },
    forwarderPids: async () => [...new Set([...forwarders.map(({ pid }) => pid), ...(await boardProcesses(folder))])],
    forwarderLines: () => linesSaid(forwarders[0]?.output ?? startedOutput),
    forwarderLinesReader: () => {
      const output = forwarders[0]?.output ?? startedOutput;
      return () => linesSaid(output);
    },
    holdDelivery: async ({ against = 'IMMEDIATE' } = {}) => {
      if ((await board.forwarderPids()).length === 0) throw new Error('holdDelivery needs a forwarder started, which makes the record');
      const holder = await recordHeld(boardFolder(folder).record, against, closing.signal);
      holders.add(holder);
      return async () => {
        if (holders.delete(holder)) letGo(holder);
      };
    },
    lapseForwarderLease: () => lapseForwarderLease(folder),
    killForwarders: async () => {
      await letForwardersRun(false);
      const started = await boardProcesses(folder);
      for (const forwarder of forwarders) {
        forwarder.kill('SIGKILL');
        await forwarder.stop();
      }
      forwarders = [];
      signalAll(started, 'SIGKILL');
      await allEnded(started);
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
      await letForwardersRun(false);
      const stopping = forwarders;
      forwarders = [];
      const started = await boardProcesses(folder);
      await stopAll(stopping);
      signalAll(started, 'SIGCONT');
      signalAll(started, 'SIGTERM');
      await allEnded(started);
    },
    close: async () => {
      closing.abort();
      await allInTurn([
        ...[...holders].map((holder) => () => letGo(holder)),
        () => rm(config, { force: true }),
        closeToNewForwarders,
        () => stopAll(forwarders.splice(0)),
        () => endBoardProcesses(folder),
        () => chmod(folder, 0o755),
        () => chmod(forwardersFolder, 0o755),
        () => rm(home, { recursive: true, force: true }),
      ]);
    },
  };
  return board;
}

newLocalBoard.capabilities = Object.freeze({ refusesImpersonation: ONE_USER, refusesListenOutsideGrants: true });

/** What this board verifies a sender by, where its grants entry names an operating-system user and where it does not. */
newLocalBoard.verifiesSenders = Object.freeze({ withUser: 'os-user', withoutUser: 'grants-alone' });

/** A connection holding the record `against` other connections, as SQLite names the hold, once no other connection does, or until `signal` aborts or the watchdog lapses. */
async function recordHeld(file, against, signal) {
  const holder = new DatabaseSync(file);
  try {
    await eventually(signal, () => heldNow(holder, against), Boolean, 'the record is held, once no other connection holds it');
    return holder;
  } catch (error) {
    holder.close();
    throw error;
  }
}

/** @returns {boolean} whether `holder` now holds the record; false while another connection does */
function heldNow(holder, against) {
  try {
    holder.exec(`BEGIN ${against}`);
    return true;
  } catch (error) {
    if (error?.errstr !== 'database is locked') throw error;
    return false;
  }
}

/** Ends the hold. It wrote nothing, so it rolls back, which unlike a commit cannot wait on another connection's read. */
/** Closes a connection that holds the record, which lets it go. */
function letGo(holder) {
  holder.close();
}

async function writeGrants(folder, name, table) {
  await writeInBoard(folder, path.join(folder, 'grants', `${name}.json`), JSON.stringify(table), systemTiming.clock.now);
}

/** Runs `board forward --watch` with its output in a file, so nothing waits on a pipe, and returns once it reports its folder; a forwarder that begins otherwise is killed. */
async function startForwarder(env, home, folder, signal) {
  const output = path.join(home, `forwarder-${randomUUID()}.out`);
  const file = await open(output, 'w');
  const started = await startWatched(process.execPath, [commandPath('board'), 'forward', '--watch', '20'], { env, stdio: ['ignore', file.fd, file.fd] });
  await file.close();
  try {
    await beganWith(output, started, { forwarding: folder }, signal);
  } catch (error) {
    await started.stop();
    throw error;
  }
  return { output, pid: started.pid, kill: started.kill, stop: started.stop };
}

/** Commits `text` as the member's record on the version it is at, as one of the member's writers would. */
async function placedRecordText(folder, member, text) {
  const own = await ownFoldersOf(boardFolder(folder), MemberId.parse(member));
  const { version } = await readOwnedRecord(own.memberRecord);
  if (!(await commitOwnedRecord(writerInOwnFolders(own), own.memberRecord, version, text, systemTiming.clock.now))) throw new Error(`another write of ${member}'s record landed while its text was placed`);
}
