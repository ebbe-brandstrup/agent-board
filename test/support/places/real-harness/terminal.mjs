import { access, open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NO_CASE, eventually } from '../../values/watchdog.mjs';
import { endProcessTree, isExecutable, runProcess, startWatched } from '../run-board.mjs';
import { programOn } from '../../values/harness-setups.mjs';
import { terminalOn } from '../../values/terminal.mjs';
import { commandLine } from '../../values/command-line.mjs';

/**
 * Each window stays once its program ends, and runs its command line with `/bin/sh`, which reads
 * no file of the owner's, rather than the owner's shell.
 */
const TERMINAL_CONFIGURATION = 'set-option -g remain-on-exit on\nset-option -g default-shell /bin/sh\n';

/**
 * The environment of the tmux server and its commands: the search path alone. Each window's command
 * line sets the whole environment of its program.
 */
const TMUX_ENVIRONMENT = { PATH: process.env.PATH };

/** The size of every window, wide enough that a harness's lines are not wrapped. */
const SIZE = ['-x', '200', '-y', '50'];

/**
 * Whether a terminal of the test's own can be made here, by the `tmux` on the tests' own search
 * path, or why a case that needs one is left out (`terminalOn`).
 *
 * @returns {{ tmux: string } | { leftOut: string }}
 */
export function terminalHere() {
  return terminalOn(programOn('tmux', process.env.PATH, isExecutable));
}

/**
 * A terminal of the test's own, in which a harness runs as it does for a person: a tmux server on a
 * socket in `folder`, reading only the configuration made beside it, with no tie to any other tmux
 * server. The server runs in the foreground as the test file's own child, started through
 * `startWatched`, so it ends with the file however the file ends, and the programs in its windows
 * lose their terminal with it. Each program runs in a window of its own, which stays once its
 * program has ended, with what it last showed.
 *
 * @param {string} folder a folder of the test's own, where the socket is made
 * @returns {{ open: (name: string, run: Parameters<typeof commandLine>[0], cwd: string) => Promise<Window>, killServer: () => void, close: () => Promise<void> }}
 *   `open` runs the program `run` names, as `commandLine` runs it, in a new window named `name`, in the folder
 *   `cwd`; `killServer` ends the server outright with SIGKILL, so every window's terminal is gone at
 *   once, as when a harness holding the terminals its commands run in is killed; `close` ends every
 *   process each window started, and every process below it, by its id, and then the server
 */
export function newTerminal(folder) {
  const socket = path.join(folder, 'tmux.sock');
  const configuration = path.join(folder, 'tmux.conf');
  const asTmux = (args) => ['-S', socket, '-f', configuration, ...args];
  const tmux = async (...args) => {
    const { status, stdout, stderr } = await runProcess('tmux', asTmux(args), { env: TMUX_ENVIRONMENT });
    if (status !== 0) throw new Error(`tmux ${args[0]} failed: ${stderr}`);
    return stdout;
  };
  const opened = [];
  let server;
  return {
    async open(name, run, cwd) {
      server ??= await serverOn(socket, configuration, asTmux);
      const where = opened.length === 0 ? ['new-session', '-d', '-s', 'test', ...SIZE] : ['new-window', '-t', 'test'];
      const pid = Number((await tmux(...where, '-P', '-F', '#{pane_pid}', '-n', name, '-c', cwd, commandLine(run))).trim());
      const window = windowOf(tmux, `test:${name}`, pid);
      opened.push(window);
      return window;
    },
    killServer() {
      server?.kill('SIGKILL');
    },
    async close() {
      for (const { pid } of opened) await endProcessTree(pid);
      await server?.stop();
    },
  };
}

/**
 * Starts the terminal's tmux server, in the foreground, and resolves once its socket is made. What
 * it says on standard error goes to a file beside the socket, which outlasts a server that ends
 * before its output could be read.
 *
 * @throws {Error} at once where the server ends before making its socket, with its exit status and
 *   what it said, such as a tmux that is not installed or refuses its socket's path
 */
async function serverOn(socket, configuration, asTmux) {
  await writeFile(configuration, TERMINAL_CONFIGURATION);
  const saidIn = `${socket}.err`;
  const said = await open(saidIn, 'w');
  let server;
  try {
    server = await startWatched('tmux', asTmux(['-D']), { env: TMUX_ENVIRONMENT, stdio: ['ignore', 'ignore', said.fd] });
  } finally {
    await said.close();
  }
  let endedWith;
  server.exited.then((status) => { endedWith = status; });
  const socketMade = () => access(socket).then(() => true, () => false);
  const made = await eventually(NO_CASE, async () => ((await socketMade()) ? 'made' : endedWith && 'ended'), Boolean, `the tmux server makes its socket ${socket}, or ends`);
  if (made === 'ended') throw new Error(`the tmux server ended before making its socket ${socket}, with ${endedWith.filter((part) => part !== null).join(' ')}: ${(await readFile(saidIn, 'utf8')).trim()}`);
  return server;
}

/**
 * @typedef {object} Window
 * @property {number} pid the id of the program the window runs, which replaces the shell that starts it (`commandLine`), so it is that
 *   program's on every platform
 * @property {(text: string) => Promise<void>} type gives the program `text` as one bracketed paste, and then Enter as
 *   a key of its own, so the program is told where the text ends. Keys typed one by one arrive as a burst, and a
 *   program that takes a burst as a paste, as Codex does, takes an Enter inside it as a newline of the text rather
 *   than a submit; the paste says where it ends without inferring it from what the window draws. tmux brackets
 *   the paste where the program asked for bracketed paste, as every harness the tests drive does
 * @property {(...keys: string[]) => Promise<void>} keys presses each key named, as tmux names keys
 * @property {() => Promise<string>} screen what the window shows
 * @property {() => Promise<boolean>} ended whether the window's program has ended
 * @property {() => Promise<void>} close closes the window as a person closes a terminal: its terminal goes, and the
 *   programs in it are hung up
 */

/** @returns {Window} */
function windowOf(tmux, target, pid) {
  const screen = () => tmux('capture-pane', '-p', '-t', target);
  /** The window's own tmux buffer, which a typed text is pasted from and removed from as it is pasted. */
  const typed = `typed in ${target}`;
  return {
    pid,
    screen,
    ended: async () => (await tmux('display-message', '-p', '-t', target, '#{pane_dead}')).trim() === '1',
    async close() {
      await tmux('kill-window', '-t', target);
    },
    async keys(...keys) {
      await tmux('send-keys', '-t', target, ...keys);
    },
    async type(text) {
      await tmux('set-buffer', '-b', typed, '--', text);
      await tmux('paste-buffer', '-p', '-d', '-b', typed, '-t', target);
      await tmux('send-keys', '-t', target, 'Enter');
    },
  };
}
