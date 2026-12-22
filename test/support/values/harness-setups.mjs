import path from 'node:path';

/** The key a harness sends the scripted model, which is on loopback alone (`harnessEnvironment`). */
export const SCRIPTED_MODEL_KEY = 'scripted-model-key-sent-to-loopback-only';

/** The model name a harness is started with, which the scripted model answers for whatever it is. */
const MODEL = 'scripted';

/**
 * How each harness is run against the scripted model in state of the test's own, one row per
 * harness. Each row: `program`, the command that runs the harness; `modelInterface`, the interface it speaks
 * to its model; `ready`, what its window shows once it takes a prompt; `environment`, the variables
 * that point it at the scripted model and keep its state in the test's folders; `seeds`, the files
 * under its home that answer what it asks at first start; `start`, its arguments with the board's
 * door installed; `resume`, `continue` and `fork`, the arguments added to take up a session; `exit`
 * and `compact`, what is typed to end a session and to compact it; `sendNow`, the keys that send a
 * line typed mid-turn at once rather than queue it for the turn's end.
 */
export const HARNESS_SETUPS = Object.freeze({
  claude: Object.freeze({
    program: 'claude',
    modelInterface: 'anthropic',
    ready: 'bypass permissions on',
    environment: ({ home, tmp }, model) => ({
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      CLAUDE_CODE_TMPDIR: tmp,
      ANTHROPIC_BASE_URL: model,
      ANTHROPIC_API_KEY: SCRIPTED_MODEL_KEY,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    }),
    seeds: ({ workspace }) => ({
      '.claude/.claude.json': JSON.stringify({
        hasCompletedOnboarding: true,
        theme: 'dark',
        bypassPermissionsModeAccepted: true,
        customApiKeyResponses: { approved: [SCRIPTED_MODEL_KEY.slice(-20)], rejected: [] },
        projects: { [workspace]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      }),
      '.claude/settings.json': JSON.stringify({ skipDangerousModePermissionPrompt: true }),
    }),
    start: (door) => ['--model', MODEL, '--dangerously-skip-permissions', '--plugin-dir', door],
    resume: (session) => ['--resume', session],
    continue: () => ['--continue'],
    fork: (session) => ['--resume', session, '--fork-session'],
    exit: '/exit',
    compact: '/compact',
    sendNow: ['C-x', 'C-s'],
  }),
});

/** The folders of a harness's state under the test's folder `root`: its home, its workspace and its temporary folder. */
export function stateFolders(root) {
  return { home: path.join(root, 'home'), workspace: path.join(root, 'workspace'), tmp: path.join(root, 'tmp') };
}

/** The variables a harness takes from the board's environment for its door: where the board is, and the fixtures its commands load. */
const FROM_THE_BOARD = ['BOARD_CONFIG', 'BOARD_FORWARDERS_CLOSED', 'NODE_OPTIONS'];

/** The folders a harness's own programs are found in, before the one Node is in. */
const SYSTEM_FOLDERS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

/**
 * The whole environment a harness runs with: a closed list, built from the arguments and nothing
 * inherited. Its home and temporary folder are under `root`; it reaches the scripted model at
 * `model` with `SCRIPTED_MODEL_KEY`, and every other host through `proxy`; its door finds the board
 * through the variables named in `FROM_THE_BOARD` and nothing else of `board`'s, and answers as
 * `member`.
 *
 * @param {object} setup a row of `HARNESS_SETUPS`
 * @param {{ root: string, model: string, proxy: string, board: Record<string, string | undefined>, member: string, nodeFolder: string }} given
 *   `root` the test's folder for this harness; `model` and `proxy` the URLs of the scripted model and
 *   the refusing proxy; `board` the environment of the board's own commands; `nodeFolder` the folder
 *   of the Node the board's commands run with
 * @returns {Record<string, string>}
 * @throws {Error} where `model` or `proxy` is not on loopback, as the key goes nowhere else
 */
export function harnessEnvironment(setup, { root, model, proxy, board, member, nodeFolder }) {
  for (const [what, url] of [['the scripted model', model], ['the proxy', proxy]]) refuseOffLoopback(what, url);
  const { home, tmp } = stateFolders(root);
  const fromTheBoard = Object.fromEntries(FROM_THE_BOARD.filter((name) => board[name] !== undefined).map((name) => [name, board[name]]));
  return {
    PATH: [...SYSTEM_FOLDERS, nodeFolder].join(':'),
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    HOME: home,
    TMPDIR: tmp,
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    NO_PROXY: '127.0.0.1',
    ...fromTheBoard,
    BOARD_MEMBER: member,
    ...setup.environment(stateFolders(root), model),
  };
}

function refuseOffLoopback(what, url) {
  if (new URL(url).hostname !== '127.0.0.1') throw new Error(`${what} must be on loopback, 127.0.0.1, not ${url}`);
}

/**
 * Whether the harness `name` can be run here, and where, or why its cases are left out: it runs
 * only on macOS, whose sandbox keeps it from the owner's home and off every host but loopback, with
 * `tmux` for its terminal, and only where it is installed.
 *
 * @param {keyof typeof HARNESS_SETUPS} name
 * @param {{ platform: string, program: string | undefined, tmux: string | undefined }} found the
 *   platform, and where the harness's program and `tmux` were found, undefined where they were not
 * @returns {{ program: string } | { leftOut: string }}
 */
export function harnessHere(name, { platform, program, tmux }) {
  if (platform !== 'darwin') return { leftOut: `${name} is run only where a sandbox keeps it from the owner's home, on macOS, not on ${platform}` };
  if (tmux === undefined) return { leftOut: `${name} is run in a terminal of the test's own, and tmux, which makes it, is not on the search path` };
  if (program === undefined) return { leftOut: `${name} is not installed: no ${HARNESS_SETUPS[name].program} on the search path` };
  return { program };
}

/**
 * Where `program` is found on `searchPath`, as a shell finds a command: the first folder holding an
 * executable of that name.
 *
 * @param {string} program
 * @param {string | undefined} searchPath folders joined by `:`
 * @param {(file: string) => boolean} isExecutable
 * @returns {string | undefined} the program's path, undefined where no folder holds it
 */
export function programOn(program, searchPath, isExecutable) {
  return (searchPath ?? '').split(':').filter(Boolean).map((folder) => path.join(folder, program)).find(isExecutable);
}

/**
 * The files a program is reached through and the folder it is installed in: each symbolic link the
 * system follows on the way from `program` to the file it runs, whether the link is the file or a
 * folder on its path, and the folder of the file they end at, or the installation above it where
 * that folder is a `bin`, as a package keeps what its program loads beside its `bin`. Node is such a
 * program too.
 *
 * @param {string} program an absolute path
 * @param {(file: string) => string | undefined} linkAt where the link `file` points, as written in
 *   it, relative to its folder or absolute; undefined where `file` is no link
 * @returns {string[]}
 * @throws {Error} where the links go round more than `MOST_LINKS` times, as the system refuses them
 */
export function installedFiles(program, linkAt) {
  const links = [];
  let file = program;
  for (let link = firstLinkOn(file, linkAt); link !== undefined; link = firstLinkOn(file, linkAt)) {
    if (links.length === MOST_LINKS) throw new Error(`${program} is reached through more than ${MOST_LINKS} links`);
    links.push(link);
    file = path.join(path.resolve(path.dirname(link), linkAt(link)), path.relative(link, file));
  }
  return [...links, installedIn(path.dirname(file))];
}

/** The installation a program's folder belongs to: the folder above it where it is a `bin`, and the folder itself otherwise. */
const installedIn = (folder) => (path.basename(folder) === 'bin' ? path.dirname(folder) : folder);

/** The most links followed to reach a program, as macOS's `MAXSYMLINKS`. */
const MOST_LINKS = 32;

/** The first folder or file on `file`'s path, from the root, that is a link; undefined where none is. */
function firstLinkOn(file, linkAt) {
  const names = file.split(path.sep).slice(1);
  return names.map((_, at) => path.join(path.sep, ...names.slice(0, at + 1))).find((reached) => linkAt(reached) !== undefined);
}
