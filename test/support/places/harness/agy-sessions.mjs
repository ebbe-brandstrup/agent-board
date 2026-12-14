import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventually, NO_CASE, settles } from '../../values/watchdog.mjs';
import { allInTurn, killIfStill, startWatched } from '../run-board.mjs';
import { processesFileOf } from './hook.mjs';
import { GRANTS } from '../../values/members.mjs';
import { agyPluginPath } from '../commands.mjs';

const STAND_IN_AGY = fileURLToPath(new URL('./stand-in-agy.mjs', import.meta.url));

/**
 * The stand-in agy sessions a case starts on a board, each running the agy plugin as the member it is
 * given and reaching the board through that member's environment, the board's `envOf(member)`.
 *
 * - `start(member, { id?, background? })` starts a session on the conversation `id` (a new one by
 *   default); with `background` it runs another background command beside the receiver.
 * - Each session's `events()` resolves to what it did so far, one object per event, and its
 *   `event(name, nth?)` waits for its `nth` event of that name, the first by default.
 * - `close()` kills every session, then every command a session started that is still the process
 *   its hook recorded, by its start, then removes the sessions'
 *   folder: each step runs whatever an earlier one did, so one that fails leaves no session and no
 *   other session's commands running.
 *
 * @param {object} board a board factory's board
 * @param {AbortSignal} signal the test's signal, which ends every wait
 */
async function agySessionsOn(board, signal) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'board-agy-sessions-'));
  const started = [];
  const eventFiles = [];
  const linesIn = async (file) => completeLinesOf(await readFile(file, 'utf8').catch(() => '')).map((line) => JSON.parse(line));
  const start = (member, { id, background = false } = {}) => {
    const events = path.join(scratch, `session-${eventFiles.length + 1}.jsonl`);
    eventFiles.push(events);
    const env = { ...board.envOf(member), BOARD_MEMBER: member, ...(id === undefined ? {} : { STAND_IN_SESSION_ID: id }), ...(background ? { STAND_IN_BACKGROUND: '1' } : {}) };
    started.push(startWatched(process.execPath, [STAND_IN_AGY, events, agyPluginPath()], { env, stdio: ['ignore', 'ignore', 'ignore'] }));
    const named = (list, name) => list.filter(({ event }) => event === name);
    const session = {
      events: () => linesIn(events),
      event: (name, nth = 0) => eventually(signal, session.events, (list) => named(list, name).length > nth, `the session's ${name} event number ${nth + 1}`).then((list) => named(list, name)[nth]),
    };
    return session;
  };
  const killSession = async (starting) => {
    const session = await starting;
    session.kill('SIGKILL');
    await settles(NO_CASE, session.exited, `stand-in agy session ${session.pid} exits on SIGKILL`);
  };
  /** Kills each command a session's hooks started that still runs as the process recorded, never a later holder of its id. */
  const killCommandsOf = async (events) => {
    const commands = await linesIn(processesFileOf(events));
    await allInTurn(commands.map((command) => () => killIfStill(command)));
  };
  return {
    start,
    close: () => allInTurn([
      ...started.map((starting) => () => killSession(starting)),
      ...eventFiles.map((events) => () => killCommandsOf(events)),
      () => rm(scratch, { recursive: true, force: true }),
    ]),
  };
}

/**
 * The lines of `text` that end in a line end: a session writes each event as one line ending in
 * `\n`, so a line without one is an event still being written, or one a killed session left half
 * written, and is not yet an event.
 *
 * @param {string} text
 * @returns {string[]}
 */
function completeLinesOf(text) {
  return text.split('\n').slice(0, -1).filter(Boolean);
}

/**
 * Registers the hooks that give each test of a case on stand-in agy sessions a fresh board with the
 * members' grants, a running forwarder and `agySessionsOn` it, and that end every session and what
 * it started before the board is closed, so none of them outlives its board.
 *
 * @param {object} hooks `beforeEach` and `afterEach` from the watchdog
 * @param {() => Promise<object>} newBoard the adapter's board factory
 * @returns {{ board: () => object, sessions: () => object, signal: () => AbortSignal }} getters for the test's own
 */
export function agySessionsForEachTest({ beforeEach, afterEach }, newBoard) {
  let current;
  beforeEach(async (t) => {
    const board = await newBoard();
    await board.grant(GRANTS);
    await board.start();
    current = { board, sessions: await agySessionsOn(board, t.signal), signal: t.signal };
  });
  afterEach(() => allInTurn([() => current.sessions.close(), () => current.board.close()]));
  return { board: () => current.board, sessions: () => current.sessions, signal: () => current.signal };
}
