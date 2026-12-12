import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eventually, NO_CASE, settles } from '../../values/watchdog.mjs';
import { startSupervised } from '../run-board.mjs';
import { GRANTS } from '../../values/members.mjs';
import { agyPluginPath, commandPath } from '../commands.mjs';

const RECEIVE = commandPath('board-receive');
const READ = commandPath('board-read');
const HARNESS = fileURLToPath(new URL('../harness/', import.meta.url));

/** How long `nextHandedOver` waits before it takes the member to have nothing unread. */
const NOTHING_UNREAD_AFTER_MS = 3000;

const quoted = (part) => `'${part.replaceAll("'", "'\\''")}'`;
const commandLine = (parts) => parts.map(quoted).join(' ');

/** The command a harness's settings run to arm a member's receiver, and to run its read door. */
export const receiveCommand = (member, harness, extra = [], nodeArgs = []) => commandLine([process.execPath, ...nodeArgs, RECEIVE, '--as', member, '--harness', harness, ...extra]);

/** The node arguments that run a receiver on the clock `clock-ahead.mjs` gives it. */
const CLOCK_AHEAD_ARGS = ['--import', pathToFileURL(path.join(HARNESS, 'clock-ahead.mjs')).href];
export const readCommand = (member, harness) => commandLine([process.execPath, READ, '--as', member, '--harness', harness]);

/** A receiver's standard output as the value it printed. */
const valueOf = (stdout) => (stdout === '' ? undefined : JSON.parse(stdout));

/**
 * The sessions and receivers a receiver contract case starts on a board, each reaching the board
 * through its member's environment, the board's `envOf(member)`, with the stand-in harnesses'
 * `codex` first on the path. Every process started is stopped by `close`.
 *
 * - `agy(member, { id?, background? })` starts a stand-in agy session with the agent-board plugin,
 *   as the member `BOARD_MEMBER` names, on the conversation `id` (a new one by default); with
 *   `background` it runs another background command beside the receiver.
 * - `claude(member, { stoppedBeforeStart?, clockAhead? })` and `pi(member)` start a stand-in session
 *   of that harness, its hooks running `board-receive`; a claude session with `stoppedBeforeStart`
 *   has its first hook's shell stop itself before it starts the receiver, and with
 *   `clockAhead: { after, by }` its receivers run on a clock that runs `by` milliseconds ahead from
 *   `after` into each receiver's process.
 * - Each session's `events()` resolves to what it did so far, one object per event, its
 *   `event(name, nth?)` waits for its `nth` event of that name, the first by default, and its
 *   `crash()` kills it with SIGKILL. A claude session also has `type()`, which gives it a prompt
 *   typed by hand, holding no message, and `compact()`, which compacts its conversation in the same
 *   process.
 * - `receiver(member, harness, extra?, env?)` runs `board-receive` as a process the case started,
 *   with nothing on its standard input, resolving `ended` to its `{ status, value, stderr }`; its
 *   `kill(signal)` signals it.
 * - `codexCalls()` resolves to each call of the stand-in `codex`, `{ argv, pid }`.
 * - `nextHandedOver(member)` arms a codex receiver for the member in a session of its own, waits for its first hand-over,
 *   stops it and resolves to the ids it handed over, oldest first, from the member's oldest unread
 *   message; none where it has handed nothing over within `NOTHING_UNREAD_AFTER_MS`.
 *
 * @param {object} board a board factory's board
 * @param {AbortSignal} signal the test's signal, which ends every wait
 */
export async function sessionsOn(board, signal) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'board-sessions-'));
  const codexLog = path.join(scratch, 'codex.jsonl');
  const envOf = (member) => ({ ...board.envOf(member), PATH: `${HARNESS}${path.delimiter}${board.envOf(member).PATH}`, STAND_IN_CODEX_LOG: codexLog });
  const started = [];
  const sessionEvents = [];
  let sessions = 0;
  let lookers = 0;
  const linesIn = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  /** Starts a stand-in session; each entry of `signalsTaken` names a method that sends the stand-in that signal. */
  const startSession = (script, member, harness, { extraEnv = {}, command = receiveCommand(member, harness), signalsTaken = {} } = {}) => {
    sessions += 1;
    const events = path.join(scratch, `session-${sessions}.jsonl`);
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
      event: (name, nth = 0) => eventually(signal, session.events, (list) => named(list, name).length > nth, `the session's ${name} event number ${nth + 1}`).then((list) => named(list, name)[nth]),
      crash: () => endedBy('SIGKILL'),
      ...Object.fromEntries(Object.entries(signalsTaken).map(([method, name]) => [method, () => signalled(name)])),
    };
    return session;
  };
  const receiver = (member, harness, extra = [], extraEnv = {}) => {
    const child = startSupervised(process.execPath, [RECEIVE, '--as', member, '--harness', harness, ...extra], { env: { ...envOf(member), ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    started.push(child);
    const ended = child.then(({ supervisor }) => {
      supervisor.stdin.end();
      const output = { stdout: '', stderr: '' };
      supervisor.stdout.on('data', (chunk) => { output.stdout += chunk; });
      supervisor.stderr.on('data', (chunk) => { output.stderr += chunk; });
      return new Promise((resolve) => supervisor.once('close', (status) => resolve({ status, value: valueOf(output.stdout), stderr: output.stderr })));
    });
    return { ended, kill: async (name) => (await child).kill(name) };
  };
  const codexCalls = () => linesIn(codexLog);
  return {
    claude: (member, { stoppedBeforeStart = false, clockAhead } = {}) => startSession('stand-in-claude.mjs', member, 'claude', {
      extraEnv: {
        ...(stoppedBeforeStart ? { STAND_IN_STOPPED_BEFORE_START: '1' } : {}),
        ...(clockAhead === undefined ? {} : { STAND_IN_CLOCK_AHEAD_AFTER_MS: String(clockAhead.after), STAND_IN_CLOCK_AHEAD_BY_MS: String(clockAhead.by) }),
      },
      command: receiveCommand(member, 'claude', [], clockAhead === undefined ? [] : CLOCK_AHEAD_ARGS),
      signalsTaken: { type: 'SIGUSR1', compact: 'SIGUSR2' },
    }),
    pi: (member) => startSession('stand-in-pi.mjs', member, 'pi'),
    agy: (member, { id, background = false } = {}) => startSession('stand-in-agy.mjs', member, 'agy', {
      extraEnv: {
        BOARD_MEMBER: member,
        ...(id === undefined ? {} : { STAND_IN_SESSION_ID: id }),
        ...(background ? { STAND_IN_BACKGROUND: '1' } : {}),
      },
      command: agyPluginPath(),
    }),
    receiver,
    codexCalls,
    nextHandedOver: async (member) => {
      const callsBefore = (await codexCalls()).length;
      lookers += 1;
      const next = receiver(member, 'codex', ['--session', `next-${lookers}`, '--timeout', String(NOTHING_UNREAD_AFTER_MS)]);
      await Promise.race([eventually(signal, codexCalls, (calls) => calls.length > callsBefore), next.ended]);
      await next.kill('SIGTERM');
      return (await next.ended).value.handedOver;
    },
    close: async () => {
      const receivers = (await Promise.all(sessionEvents.map(linesIn))).flat().filter(({ event }) => ['receiver-started', 'background-started'].includes(event));
      for (const { pid } of [...receivers, ...(await linesIn(codexLog))]) killIfRunning(pid);
      const running = (await Promise.allSettled(started)).filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
      for (const child of running) child.kill('SIGKILL');
      await Promise.all(running.map((child) => settles(NO_CASE, child.exited, `process ${child.pid}, which the case started, exits on SIGKILL`)));
      await rm(scratch, { recursive: true, force: true });
    },
  };
}

/**
 * Registers the hooks that give each test of a receiver case a fresh board with the members'
 * grants, a running forwarder and `sessionsOn` it, and that stop every session and receiver before
 * the board is closed, so none of them outlives its board.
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
  afterEach(async () => {
    await current.sessions.close();
    await current.board.close();
  });
  return { board: () => current.board, sessions: () => current.sessions, signal: () => current.signal };
}

/** @param {number} pid @returns {boolean} whether a process with this id is running */
export function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

function killIfRunning(pid) {
  if (isRunning(pid)) process.kill(pid, 'SIGKILL');
}
