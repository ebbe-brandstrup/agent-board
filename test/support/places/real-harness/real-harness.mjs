import { accessSync, constants, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { doorPath } from '../commands.mjs';
import { allInTurn } from '../run-board.mjs';
import { NO_CASE, eventually } from '../../values/watchdog.mjs';
import { commandLine, sandboxProfile } from '../../values/command-line.mjs';
import { HARNESS_SETUPS, harnessEnvironment, harnessHere, installedFiles, programOn, stateFolders } from '../../values/harness-setups.mjs';
import { startRefusingProxy, startScriptedModel } from './scripted-model.mjs';
import { newTerminal } from './terminal.mjs';

/** This package's folder, whose fixtures the board's commands load where a test's board environment names one. */
const THE_PACKAGE = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)));

const isExecutable = (file) => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Where the harness `name` is installed, found on the tests' own search path, or why a test of it
 * is left out (`harnessHere`).
 *
 * @param {keyof typeof HARNESS_SETUPS} name
 * @returns {{ program: string } | { leftOut: string }}
 */
export function installedHarness(name) {
  const found = (program) => programOn(program, process.env.PATH, isExecutable);
  return harnessHere(name, { platform: process.platform, program: found(HARNESS_SETUPS[name].program), tmux: found('tmux') });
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
  const folders = stateFolders(root);
  await Promise.all(Object.values(folders).map((folder) => mkdir(folder, { recursive: true })));
  await seeded(folders.home, setup.seeds(folders));
  const door = doorPath(name);
  const model = await startScriptedModel(setup.modelInterface, { reply: { board: path.join(door, 'board.mjs'), as: member } });
  const proxy = await startRefusingProxy();
  const environment = harnessEnvironment(setup, { root, model: model.url, proxy: proxy.url, board: boardEnvironment, member, nodeFolder: path.dirname(process.execPath) });
  const confinement = sandboxProfile({ ownerHome: realpathSync(homedir()), own: [root, boardFolder].map((folder) => realpathSync(folder)), readable: [...installedFiles(program, linkAt), ...installedFiles(process.execPath, linkAt), THE_PACKAGE].map(resolvedName) });
  const terminal = newTerminal(root);
  let windows = 0;
  const open = async (args) => {
    windows += 1;
    const window = await terminal.open(`w${windows}`, commandLine({ program, args: [...args, ...setup.start(door)], environment, confinement }), folders.workspace);
    await eventually(NO_CASE, () => readiness(window), ({ shown }) => shown.includes(setup.ready), `${name} shows it is ready for a prompt`);
    return window;
  };
  return {
    model,
    proxy,
    start: () => open([]),
    resume: (session) => open(setup.resume(session)),
    continue: () => open(setup.continue()),
    fork: (session) => open(setup.fork(session)),
    exit: (window) => window.type(setup.exit),
    compact: async (window) => {
      await window.type(setup.compact);
      await window.keys(...setup.sendNow);
    },
    close: () => allInTurn([() => terminal.close(), () => model.close(), () => proxy.close()]),
  };
}

/**
 * @typedef {object} RealHarness
 * @property {{ url: string, turns: object[], handOvers: (id: string) => number }} model the scripted model, with each turn it
 *   answered and how many of them carried a given message framed
 * @property {{ url: string, refused: string[] }} proxy the proxy, with each host it refused
 * @property {() => Promise<import('./terminal.mjs').Window>} start a new session, in a window of its own
 * @property {(session: string) => Promise<import('./terminal.mjs').Window>} resume the session `session`, taken up
 * @property {() => Promise<import('./terminal.mjs').Window>} continue the workspace's last session, taken up
 * @property {(session: string) => Promise<import('./terminal.mjs').Window>} fork a new session forked from `session`
 * @property {(window: import('./terminal.mjs').Window) => Promise<void>} exit asks the session in `window` to end
 * @property {(window: import('./terminal.mjs').Window) => Promise<void>} compact asks the session in `window` to compact
 *   now, mid-turn too
 * @property {() => Promise<void>} close ends every process the harness started and the model and proxy
 */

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
