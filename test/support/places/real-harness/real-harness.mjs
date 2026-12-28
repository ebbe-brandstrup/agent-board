import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { doorPath } from '../commands.mjs';
import { allInTurn, isExecutable, runProcess } from '../run-board.mjs';
import { NO_CASE, eventually } from '../../values/watchdog.mjs';
import { sandboxProfile } from '../../values/command-line.mjs';
import { HARNESS_SETUPS, harnessEnvironment, harnessHere, installedFiles, programOn, stateFolders } from '../../values/harness-setups.mjs';
import { startRefusingProxy, startScriptedModel } from './scripted-model.mjs';
import { newTerminal, terminalHere } from './terminal.mjs';

/** This package's folder, whose fixtures the board's commands load where a test's board environment names one. */
const THE_PACKAGE = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)));

/**
 * Where the harness `name` is installed, found on the tests' own search path, or why a test of it
 * is left out (`harnessHere`).
 *
 * @param {keyof typeof HARNESS_SETUPS} name
 * @returns {{ program: string } | { leftOut: string }}
 */
export function installedHarness(name) {
  const found = (program) => programOn(program, process.env.PATH, isExecutable);
  return harnessHere(name, { platform: process.platform, program: found(HARNESS_SETUPS[name].program), terminal: terminalHere() });
}

/**
 * The real harness `name`, installed at `program`, run with its board door against the scripted
 * model, in state of the test's own under `root`, a folder outside the owner's home, and confined
 * there by the platform's sandbox, which lets it write only there and in `boardFolder`. Its
 * sessions answer as `member` on the board whose commands run in `boardEnvironment` and keep its
 * record in `boardFolder`.
 *
 * @param {keyof typeof HARNESS_SETUPS} name
 * @param {{ program: string, root: string, member: string, boardEnvironment: Record<string, string | undefined>, boardFolder: string }} given
 * @returns {Promise<RealHarness>}
 */
export async function startRealHarness(name, { program, root, member, boardEnvironment, boardFolder }) {
  const setup = HARNESS_SETUPS[name];
  const folders = stateFolders(realpathSync(root));
  await Promise.all(Object.values(folders).map((folder) => mkdir(folder, { recursive: true })));
  await symlink(program, path.join(folders.programs, setup.program));
  const door = await installedDoor(doorPath(name), setup.doorInstalled?.(folders));
  const model = await startScriptedModel(setup.modelInterface, { reply: { board: path.join(door, 'board.mjs'), as: member } });
  await seeded(folders.home, setup.seeds(folders, { model: model.url, door, doorFile: (file) => readFileSync(path.join(door, file), 'utf8') }));
  const proxy = await startRefusingProxy();
  const environment = harnessEnvironment(setup, { root, model: model.url, proxy: proxy.url, board: boardEnvironment, member, nodeFolder: path.dirname(process.execPath) });
  const confinement = sandboxProfile({ ownerHome: realpathSync(homedir()), own: [root, boardFolder].map((folder) => realpathSync(folder)), readable: [...installedFiles(program, linkAt), ...installedFiles(process.execPath, linkAt), THE_PACKAGE].map(resolvedName), ports: [model.url, proxy.url].map((url) => Number(new URL(url).port)), allowances: setup.sandbox });
  let reviewed = setup.review === null;
  /** Trusts the door where the harness asks its user to at its first start, as the README tells a user to. */
  const trusted = async (window) => {
    await eventually(NO_CASE, () => readiness(window), ({ shown }) => shown.includes(setup.review.shows), `${name} asks for its door to be trusted`);
    await window.keys(...setup.review.keys);
  };
  const terminal = newTerminal(root);
  let windows = 0;
  /** Types `prompt`, and waits until the session has asked the model about it, so a case that holds the model's next answer does not hold this one. */
  const firstPromptAsked = async (window, prompt = setup.firstPrompt) => {
    const asked = model.sessionRequestsSoFar();
    await window.type(prompt);
    await eventually(NO_CASE, () => model.sessionRequestsSoFar(), (now) => now > asked, `${name} asks the model about its first prompt`);
  };
  /** Opens a window running the harness with `args`, and once it is ready types `typed` where given, waiting until the window shows `shown`, then the row's first prompt (unless overridden by `firstPrompt`). */
  const open = async (args, { typed, shown, firstPrompt = setup.firstPrompt } = {}) => {
    windows += 1;
    const window = await terminal.open(`w${windows}`, { program, args: [...args, ...setup.start(door, folders)], environment, confinement }, folders.workspace);
    if (!reviewed) await trusted(window);
    reviewed = true;
    await eventually(NO_CASE, () => readiness(window), ({ shown: now }) => now.includes(setup.ready), `${name} shows it is ready for a prompt`);
    if (typed !== undefined) {
      await window.type(typed);
      await eventually(NO_CASE, () => readiness(window), ({ shown: now }) => shown.test(now), `${name} shows what ${typed} does`);
    }
    if (firstPrompt !== null) await firstPromptAsked(window, firstPrompt);
    return window;
  };
  return {
    door,
    folders,
    model,
    proxy,
    start: (args = [], options) => open(args, options),
    resume: (session) => open(setup.resume(session)),
    continue: () => open(setup.continue()),
    fork: (session) => {
      const { args, typed, shown } = setup.fork(session);
      return open(args, { typed, shown });
    },
    print: async (prompt) => {
      windows += 1;
      const window = await terminal.open(`w${windows}`, { program, args: [...setup.print(prompt), ...setup.start(door, folders)], environment, confinement }, folders.workspace);
      await eventually(NO_CASE, () => window.ended(), (ended) => ended, `${name} exits once it has answered the prompt it was given in print mode`);
    },
    exit: (window) => window.type(setup.exit),
    abort: (window) => window.keys(...setup.abort),
    taskEnded: (window, session) => taskEnded(setup.taskEnded, { window, session, folders }),
    compact: async (window) => {
      await window.type(setup.compact);
      await window.keys(...setup.sendNow);
    },
    receivers: async () => (await processesRunning(receiverOf(door))).map(({ pid }) => pid),
    close: () => allInTurn([() => terminal.close(), () => doorProgramsEnded(door), () => model.close(), () => proxy.close()]),
    nothingLeftRunning: () => doorProcessesEnded(door),
  };
}

/**
 * @typedef {object} RealHarness
 * @property {string} door the folder the harness loads its board door from
 * @property {{ home: string, workspace: string, tmp: string, programs: string }} folders the state folders under `root`
 * @property {{ url: string, turns: object[], handOvers: (id: string) => number, requestsSoFar: () => number, sessionRequestsSoFar: () => number, handOversPerRun: (id: string, starts: { at: number, savedUnsent: boolean }[]) => number[], whereShown: (id: string, from?: number) => object[], carrying: (id: string) => number, pause: (holds?: (carried: { offersTools: boolean, ids: string[] }) => boolean) => { held: object[], resume: () => void } }} model the
 *   scripted model, with each turn it answered, how many of them carried a given message framed, and
 *   a pause of its answers
 * @property {{ url: string, refused: string[] }} proxy the proxy, with each host it refused
 * @property {(args?: string[], options?: { firstPrompt?: string | null }) => Promise<import('./terminal.mjs').Window>} start a new session, in a window of its own, with optional extra CLI arguments and `firstPrompt` override
 * @property {(session: string) => Promise<import('./terminal.mjs').Window>} resume the session `session`, taken up
 * @property {() => Promise<import('./terminal.mjs').Window>} continue the workspace's last session, taken up
 * @property {(session: string) => Promise<import('./terminal.mjs').Window>} fork a new session forked from `session`, as
 *   the row's `fork` takes it: by its arguments, or in the session taken up by them, by what it types
 *   Each of these four waits until the harness is ready for a prompt, and types the row's `firstPrompt` where it has one,
 *   so the session's `SessionStart` hooks have run or are running, waiting until the model is asked about it.
 * @property {(prompt: string) => Promise<void>} print runs a new session in print mode, in a window of its own, with
 *   `prompt`, and resolves once the harness has exited
 * @property {(window: import('./terminal.mjs').Window) => Promise<void>} exit asks the session in `window` to end
 * @property {(window: import('./terminal.mjs').Window) => Promise<void>} abort aborts the turn the session in `window` runs
 * @property {(window: import('./terminal.mjs').Window) => Promise<void>} compact asks the session in `window` to compact
 *   now, mid-turn too
 * @property {(window: import('./terminal.mjs').Window, session: string) => Promise<void>} taskEnded resolves once the
 *   harness has ended the last task of `session`, its hooks included, and takes a command typed in `window`; at once for
 *   one that refuses none
 * @property {() => Promise<number[]>} receivers the ids of the processes running the door's receiver
 * @property {() => Promise<void>} close ends every process the harness started, waits for each program of the door its
 *   hooks started apart from it to end, a receiver and one that files a turn alike, so none still writes in the board
 *   once the board is closed, and ends the model and proxy; refuses where one outlives the watchdog
 * @property {() => Promise<void>} nothingLeftRunning resolves once no process runs the door, as a receiver a hook
 *   started apart from its harness ends once the harness has; refuses where one outlives the watchdog, once it has
 *   killed it. A forwarder a door started is the board's, and runs in the board's folder, so it is called once the
 *   harness and then the board are closed, and what it finds the harness left.
 */

/**
 * The door the harness loads: `built`, the door's folder as the suites run it, or, where the
 * harness's row says it loads its door from a folder of its own (`doorInstalled`), a copy of it
 * there, as the README tells a user to copy it.
 */
async function installedDoor(built, into) {
  if (into === undefined) return built;
  await cp(built, into, { recursive: true });
  return into;
}

/** Where the symbolic link `file` points, as written in it; undefined where `file` is no link. */
const linkAt = (file) => (lstatSync(file).isSymbolicLink() ? readlinkSync(file) : undefined);

/** `file` with the folder it is in as the system resolves it, the file itself left as named, which a link must be. */
const resolvedName = (file) => path.join(realpathSync(path.dirname(file)), path.basename(file));

/** What `window` shows; refuses once its program has ended, with what it showed last. */
async function readiness(window) {
  const shown = await window.screen();
  if (await window.ended()) throw new Error(`the harness ended before it was ready for a prompt, showing:\n${shown}`);
  return { shown };
}

/** Writes each file of `files`, named by its path under `home`. */
async function seeded(home, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(home, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

/** The processes on this host, each its `pid` and its arguments `args`, whose arguments name `file`, or a file in the folder `file`, by the path given or as the system resolves it. */
async function processesRunning(file) {
  const names = [file, realpathSync(file)];
  const { stdout } = await runProcess('ps', ['-A', '-o', 'pid=,args='], { env: process.env });
  return stdout.split('\n').filter((line) => names.some((name) => line.includes(name))).map((line) => {
    const [, pid, args] = /^\s*(\d+)\s+(.*)$/.exec(line);
    return { pid: Number(pid), args };
  });
}

/**
 * Resolves once the harness itself says the last task of `session` has ended, as its row's `taskEnded` reads it: in the
 * record it keeps of the session, and then in its window, which hears of the end a moment later. The board's record of a
 * turn's end comes from a hook, before the harness has ended the task that hook is part of.
 */
async function taskEnded(row, { window, session, folders }) {
  if (row === null) return;
  await eventually(NO_CASE, () => sessionRecord(row.records(folders), session), (record) => record !== undefined && row.says(record), `the record of session ${session} says its last task has ended`);
  await eventually(NO_CASE, () => window.screen(), (shown) => !shown.includes(row.running), 'the window shows no task running');
}

/** The text of the one file under `folder` named for `session`; undefined where there is none yet. */
async function sessionRecord(folder, session) {
  const name = (await readdir(folder, { recursive: true })).find((file) => file.endsWith(`${session}.jsonl`));
  return name === undefined ? undefined : readFile(path.join(folder, name), 'utf8');
}

/** The door's receiver, which a harness's `SessionStart` hook runs. */
const receiverOf = (door) => path.join(door, 'board-receive.mjs');

/** Whether the process with the arguments `args` is a forwarder a door's program started, which is the board's to end. */
const isForwarder = (args) => args.includes('board.mjs forward');

/** Resolves once no process but a forwarder runs the door `door`: a receiver ends once the harness it watches has, any other once its work is done. */
function doorProgramsEnded(door) {
  return eventually(NO_CASE, async () => (await processesRunning(door)).filter(({ args }) => !isForwarder(args)), (running) => running.length === 0, `every program of the door in ${door} but a forwarder has ended with its harness`);
}

/**
 * Resolves once no process runs the door `door`. Where one still runs at the watchdog, it is
 * killed, so the run leaves nothing behind, and the wait's failure is thrown.
 */
async function doorProcessesEnded(door) {
  try {
    await eventually(NO_CASE, () => processesRunning(door), (running) => running.length === 0, `every process running the door in ${door} has ended, the harness and the board closed`);
  } catch (error) {
    for (const { pid } of await processesRunning(door)) killedIfRunning(pid);
    throw error;
  }
}

function killedIfRunning(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}
