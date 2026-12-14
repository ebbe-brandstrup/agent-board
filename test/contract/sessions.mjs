import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eventually, NO_CASE, settles } from '../watchdog.mjs';
import { signalled, signalledIfStill, startSupervised } from '../run-board.mjs';
import { closeInTurn } from '../close-in-turn.mjs';
import { processesFileOf } from '../harness/hook.mjs';
import { GRANTS } from './members.mjs';
import { agyPluginPath, commandPath } from '../commands.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { SessionId } from '../../src/session-id.mjs';

const RECEIVE = commandPath('board-receive');
const READ = commandPath('board-read');
const HARNESS = fileURLToPath(new URL('../harness/', import.meta.url));


const quoted = (part) => `'${part.replaceAll("'", "'\\''")}'`;
const commandLine = (parts) => parts.map(quoted).join(' ');

/** The command a harness's settings run to arm a member's receiver, and to run its read door. */
export const receiveCommand = (member, harness, extra = [], nodeArgs = []) => commandLine([process.execPath, ...nodeArgs, RECEIVE, '--as', member, '--harness', harness, ...extra]);

/** The node arguments that run a receiver on the clock `clock-ahead.mjs` gives it, which the session's `moveClockTo` moves. */
const CLOCK_AHEAD_ARGS = ['--import', pathToFileURL(path.join(HARNESS, 'clock-ahead.mjs')).href];

/** The node arguments that stop a receiver with SIGSTOP once its first write of its member's record lands (`pause-in-record-write.mjs`). */
const PAUSED_IN_RECORD_WRITE_ARGS = ['--import', pathToFileURL(path.join(HARNESS, 'pause-in-record-write.mjs')).href];
export const readCommand = (member, harness) => commandLine([process.execPath, READ, '--as', member, '--harness', harness]);

/**
 * The sessions and receivers a receiver contract case starts on a board, each reaching the board
 * through its member's environment, the board's `envOf(member)`, with the stand-in harnesses'
 * `codex` first on the path. Every process started is stopped by `close`.
 *
 * - `agy(member, { id?, background?, subagent?, declines?, receiverFails?, noCap?, wakeJoinsTurn? })` starts a stand-in agy session with the agent-board plugin, as
 *   the member `BOARD_MEMBER` names, on the conversation `id` (a new one by default); with `background` it runs another
 *   background command beside the receiver, with `subagent` it runs each hook for a subagent's conversation too, with `declines` it does not run the command a Stop
 *   answer names, with `receiverFails` its receiver finds no board configuration, with `noCap` agy sends the agent back as
 *   often as the plugin asks in a turn, and with `wakeJoinsTurn` a wake that comes after the agent was sent back joins that turn. Its `type()` gives it a prompt typed by hand.
 * - `claude(member, { ended?, stoppedBeforeStart?, rewrite?, id?, source?, receiveArgs?, movableClock?, pausedInRecordWrite? })`
 *   and `pi(member)` start a stand-in session of that harness, its hooks running `board-receive` with `receiveArgs`
 *   after the usual ones, and, with `movableClock`, each receiver on a clock that the session's `moveClockTo(time)`
 *   moves once, to run on from `time` (`clock-ahead.mjs`), and, with `pausedInRecordWrite`, each receiver stopped
 *   with SIGSTOP once its first write of the member's record lands (`pause-in-record-write.mjs`). A claude session is
 *   a new one unless `id` names the session it takes up, and starts with `source` (`startup` by default). Its
 *   `type()` gives it a prompt typed by hand, holding no message, and its `compact()` compacts its conversation in the
 *   same process.
 * - Every session's `events()` resolves to what it did so far, one object per event, and its `told()` to that as an
 *   assertion's message; its `processes()` resolves to each process its hooks started that `close` will stop,
 *   `{ pid, startedAt }`, and its `event(name, nth?)` waits for its `nth` event of that name, the first by default.
 * - `receiver(member, harness, extra?, env?, input?)` runs `board-receive` as a process the case
 *   started, with `input` on its standard input, resolving `ended` to its `{ status, value, stderr }`;
 *   its `kill(signal)` signals it, and its `parent()` resolves to the process id of the process that
 *   started it, its supervisor. A receiver whose standard output is not JSON, as an agy receiver's is
 *   the wake's text alone, resolves `ended` to `{ status, text, stderr }`, its `text` that output.
 * - `codexCalls()` resolves to each call of the stand-in `codex`, `{ argv, pid, startedAt, at }`.
 * - `nextHandedOver(member)` resolves to none where the board holds nothing unread for a new session of the member, as
 *   `unreadCount` answers. Otherwise it arms a codex receiver for the member in that session, waits for its first
 *   hand-over, stops it and resolves to the ids it handed over, oldest first, from the member's oldest unread
 *   message.
 *
 * @param {object} board a board factory's board
 * @param {AbortSignal} signal the test's signal, which ends every wait
 */
/** A receiver's standard output as the value it printed, or, where it printed text that is not JSON, as that `text`. */
function outputOf(stdout) {
  if (stdout === '') return { value: undefined };
  try {
    return { value: JSON.parse(stdout) };
  } catch {
    return { text: stdout };
  }
}

/**
 * What a session did, as an assertion's message: each event with its status, the start of its
 * output and, for a receiver that printed its outcome, why it ended. A stand-in that records a
 * receiver's output as it was printed, as the agy stand-in does, has the reason read from that output.
 */
function toldOf(events) {
  const start = (text) => (typeof text === 'string' ? text.slice(0, TOLD_OUTPUT_CHARS) : undefined);
  const endedOf = ({ value, stdout }) => (value ?? (typeof stdout === 'string' ? outputOf(stdout).value : undefined))?.ended;
  return JSON.stringify(events.map((told) => ({ event: told.event, status: told.status, stdout: start(told.stdout), stderr: start(told.stderr), ended: endedOf(told) })));
}

/** How much of each event's output a session's account in an assertion's message keeps. */
const TOLD_OUTPUT_CHARS = 160;

export async function sessionsOn(board, signal) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'board-sessions-'));
  const clockFileOf = (session) => path.join(scratch, `clock-${session}`);
  const codexLog = path.join(scratch, 'codex.jsonl');
  const envOf = (member) => ({ ...board.envOf(member), PATH: `${HARNESS}${path.delimiter}${board.envOf(member).PATH}`, STAND_IN_CODEX_LOG: codexLog });
  const started = [];
  const sessionEvents = [];
  let sessions = 0;
  let lookers = 0;
  const linesIn = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const startSession = (script, member, harness, extraEnv = {}, command = receiveCommand(member, harness)) => {
    sessions += 1;
    const events = path.join(scratch, `session-${sessions}.jsonl`);
    const clockFile = clockFileOf(sessions);
    sessionEvents.push(events);
    const child = startSupervised(process.execPath, [path.join(HARNESS, script), events, command], { env: { ...envOf(member), ...extraEnv }, stdio: ['ignore', 'ignore', 'ignore'] });
    started.push(child);
    const named = (list, name) => list.filter(({ event }) => event === name);
    const signalled = async (name) => (await child).kill(name);
    const endedBy = async (name) => {
      await signalled(name);
      await settles(signal, (await child).exited, `the stand-in ${harness} session exits on ${name}`);
    };
    const session = {
      events: () => linesIn(events),
      processes: () => linesIn(processesFileOf(events)),
      told: async () => toldOf(await linesIn(events)),
      event: (name, nth = 0) => eventually(signal, session.events, (list) => named(list, name).length > nth, `the session's ${name} event number ${nth + 1}`).then((list) => named(list, name)[nth]),
      end: () => endedBy('SIGTERM'),
      crash: () => endedBy('SIGKILL'),
      type: () => signalled('SIGUSR1'),
      compact: () => signalled('SIGUSR2'),
      moveClockTo: async (time) => {
        await writeFile(`${clockFile}.writing`, String(time));
        await rename(`${clockFile}.writing`, clockFile);
      },
    };
    return session;
  };
  const receiver = (member, harness, extra = [], extraEnv = {}, input = '') => {
    const child = startSupervised(process.execPath, [RECEIVE, '--as', member, '--harness', harness, ...extra], { env: { ...envOf(member), ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    started.push(child);
    const ended = child.then(({ supervisor }) => {
      supervisor.stdin.end(input);
      const output = { stdout: '', stderr: '' };
      supervisor.stdout.on('data', (chunk) => { output.stdout += chunk; });
      supervisor.stderr.on('data', (chunk) => { output.stderr += chunk; });
      return new Promise((resolve) => supervisor.once('close', (status) => resolve({ status, ...outputOf(output.stdout), stderr: output.stderr })));
    });
    return { ended, kill: async (name) => (await child).kill(name), parent: async () => (await child).supervisor.pid };
  };
  const codexCalls = () => linesIn(codexLog);
  const nothingUnreadFor = async (member, session) => (await (await board.portOf(member)).unreadCount(MemberId.parse(member), SessionId.parse(session))) === 0;
  return {
    claude: (member, { ended = false, stoppedBeforeStart = false, rewrite, id, source, receiveArgs, movableClock = false, pausedInRecordWrite = false } = {}) => startSession('stand-in-claude.mjs', member, 'claude', {
      ...(id === undefined ? {} : { STAND_IN_SESSION_ID: id }),
      ...(source === undefined ? {} : { STAND_IN_SOURCE: source }),
      ...(ended ? { STAND_IN_SESSION_ENDED: '1' } : {}),
      ...(rewrite === undefined ? {} : { STAND_IN_REWRITE: rewrite }),
      ...(stoppedBeforeStart ? { STAND_IN_STOPPED_BEFORE_START: '1' } : {}),
      ...(movableClock ? { STAND_IN_CLOCK_FILE: clockFileOf(sessions + 1) } : {}),
    }, receiveCommand(member, 'claude', receiveArgs, [...(movableClock ? CLOCK_AHEAD_ARGS : []), ...(pausedInRecordWrite ? PAUSED_IN_RECORD_WRITE_ARGS : [])])),
    pi: (member) => startSession('stand-in-pi.mjs', member, 'pi'),
    agy: (member, { id, background = false, subagent = false, declines = false, receiverFails = false, noCap = false, wakeJoinsTurn = false } = {}) => startSession('stand-in-agy.mjs', member, 'agy', {
      BOARD_MEMBER: member,
      ...(id === undefined ? {} : { STAND_IN_SESSION_ID: id }),
      ...(background ? { STAND_IN_BACKGROUND: '1' } : {}),
      ...(subagent ? { STAND_IN_SUBAGENT: '1' } : {}),
      ...(declines ? { STAND_IN_DECLINE: '1' } : {}),
      ...(receiverFails ? { STAND_IN_RECEIVER_FAILS: '1' } : {}),
      ...(noCap ? { STAND_IN_NO_CAP: '1' } : {}),
      ...(wakeJoinsTurn ? { STAND_IN_WAKE_JOINS_TURN: '1' } : {}),
    }, agyPluginPath()),
    receiver,
    codexCalls,
    nextHandedOver: async (member) => {
      lookers += 1;
      const session = `next-${lookers}`;
      if (await nothingUnreadFor(member, session)) return [];
      const callsBefore = (await codexCalls()).length;
      const next = receiver(member, 'codex', ['--session', session]);
      await eventually(signal, codexCalls, (calls) => calls.length > callsBefore, `a receiver of the member's next session hands over what the board holds unread for it`);
      await next.kill('SIGTERM');
      return (await next.ended).value.handedOver;
    },
    close: () => closeInTurn([
      async () => {
        const hookProcesses = (await Promise.all(sessionEvents.map((events) => linesIn(processesFileOf(events))))).flat();
        for (const started of [...hookProcesses, ...(await linesIn(codexLog))]) await signalledIfStill(started, 'SIGKILL');
      },
      async () => {
        const running = (await Promise.allSettled(started)).filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
        for (const child of running) child.kill('SIGKILL');
        await Promise.all(running.map((child) => settles(NO_CASE, child.exited, `process ${child.pid}, which the case started, exits on SIGKILL`)));
      },
      () => rm(scratch, { recursive: true, force: true }),
    ]),
  };
}

/**
 * Registers the hooks that give each test of a receiver case a fresh board with the members'
 * grants, a running forwarder and `sessionsOn` it, and that stop every session and receiver before
 * the board is closed, so none of them outlives its board. The board is closed whatever stopping
 * them throws, and that throw still fails the case.
 *
 * @param {object} hooks `beforeEach` and `afterEach` from `node:test`
 * @param {() => Promise<object>} newBoard the adapter's board factory
 * @returns {{ board: () => object, sessions: () => object, signal: () => AbortSignal }} getters for the test's own
 */
export function sessionsForEachTest({ beforeEach, afterEach }, newBoard) {
  let current;
  beforeEach(async (t) => {
    const board = await newBoard();
    await board.grant(GRANTS);
    await board.start();
    current = { board, sessions: await sessionsOn(board, t.signal), signal: t.signal };
  });
  afterEach(() => closeInTurn([() => current.sessions.close(), () => current.board.close()]));
  return { board: () => current.board, sessions: () => current.sessions, signal: () => current.signal };
}

