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
 * under its home that answer what it asks at first start and install the board's door where the
 * harness reads it from its home, given the state folders, the scripted model's URL, the door's
 * folder and a reader of the door's files; `review`, where the harness asks its user to trust the
 * door at first start, what its window shows then and the keys that trust it as the README tells a
 * user to; `doorInstalled`, the folder the harness loads the door from, which the door is copied
 * into as the README tells a user, null where the harness is given the door's folder; `start`, its
 * arguments with the board's door installed, given the door's folder and the state folders;
 * `resume` and `continue`, the arguments added to take up a session; `fork`, how a session is forked:
 * the arguments added, and where the harness forks in a session taken up by them, what is typed
 * there and what its window shows once it has forked; `sandbox`, what the harness needs of the
 * system beyond every harness (`sandboxProfile`'s allowances); `print`, the arguments that run one prompt and exit, null where no case
 * runs the harness so; `firstPrompt`, what is typed once a session is ready
 * where the harness runs its `SessionStart` hooks at a session's first prompt rather than at its start,
 * null where it runs them at its start; `exit` and `compact`, what is typed to end a session and to
 * compact it; `restart`, what is typed between turns to start the session again in its own process, null where the
 * flow types none; `savesUnsentOnExit`, whether a session that exits mid-turn saves what was handed to it
 * and not yet sent to its model into the conversation a later session takes up, as measured by the exit case; `abort`, the keys that abort a running turn; `clearEditor`, the keys that empty the prompt editor of what an abort left in it; `takesBack`, for a harness that queues a wake sent mid-turn and takes it back into the editor at an abort, whether a window's screen shows the message `id` `queued`, and `taken` back into the editor and out of the queue, null where the harness takes nothing back; `reloadKeepingRun`, what is typed to build the harness's door anew in the same run, null where nothing does; `compacted`, what its window shows once it has compacted; `summarises`, what the request a compaction makes of the model
 * asks for, null where no case compacts mid-turn; `taskEnded`, for a harness that refuses a command typed while its turn's hooks run, where under its home it
 * keeps a session's record, whether such a record says its last task ended, and what its window shows while a task runs, null where nothing typed is refused;
 * `toolAborted`, whether a window's screen shows that the abort of a turn that ran `file`'s held tool was carried out, null where no case aborts a running tool; `offers`, for each of
 * `OFFERS` (`harness-offers.mjs`), true where the harness offers it, otherwise why it does not; `sendNow`, the keys that send a line
 * typed mid-turn at once rather than queue it for the turn's end. `name` is what the harness is called.
 */
export const HARNESS_SETUPS = Object.freeze({
  claude: Object.freeze({
    name: 'Claude Code',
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
    review: null,
    doorInstalled: null,
    start: (door) => ['--model', MODEL, '--dangerously-skip-permissions', '--plugin-dir', door],
    resume: (session) => ['--resume', session],
    continue: () => ['--continue'],
    fork: (session) => ({ args: ['--resume', session, '--fork-session'] }),
    sandbox: [],
    print: (prompt) => ['-p', prompt],
    firstPrompt: null,
    exit: '/exit',
    restart: '/clear',
    savesUnsentOnExit: false,
    compact: '/compact',
    abort: ['Escape'],
    clearEditor: [],
    takesBack: null,
    reloadKeepingRun: null,
    compacted: /Compacted/i,
    summarises: /<summary> block/,
    taskEnded: null,
    toolAborted: null,
    offers: Object.freeze({
      resume: true,
      continue: true,
      fork: true,
      compactionMidTurn: true,
      compactionKeepingReceiver: 'Claude Code runs its SessionStart hooks again as it compacts, which arms a new receiver for the run compaction keeps',
      restartInProcess: true,
      abortEndsTurn: true,
      wakeAfterAbort: true,
      endOnModelError: true,
      exitRecorded: true,
      tellsUser: true,
      ownerThreads: true,
    }),
    sendNow: ['C-x', 'C-s'],
  }),
  codex: Object.freeze({
    name: 'Codex',
    program: 'codex',
    modelInterface: 'openai-responses',
    ready: 'Ask Codex',
    environment: ({ home }) => ({ CODEX_HOME: path.join(home, '.codex') }),
    seeds: ({ workspace }, { model, door, doorFile }) => ({
      '.codex/config.toml': codexConfiguration({ model, workspace }),
      '.codex/hooks.json': codexHooksInstalled(doorFile('hooks.json'), door),
    }),
    review: { shows: 'Hooks need review', keys: ['Down', 'Enter'] },
    doorInstalled: null,
    start: () => ['--no-daemon', '--dangerously-bypass-approvals-and-sandbox'],
    resume: (session) => ['resume', session],
    continue: () => ['resume', '--last'],
    fork: (session) => ({ args: ['fork', session] }),
    sandbox: [],
    print: null,
    firstPrompt: 'hello',
    exit: '/exit',
    restart: null,
    savesUnsentOnExit: false,
    compact: '/compact',
    abort: ['Escape'],
    clearEditor: [],
    takesBack: null,
    reloadKeepingRun: null,
    compacted: /Context compacted/,
    summarises: null,
    taskEnded: Object.freeze({
      records: ({ home }) => path.join(home, '.codex', 'sessions'),
      says: (record) => ['task_complete', 'turn_aborted'].includes([...record.matchAll(/"type":"event_msg","payload":\{"type":"(task_started|task_complete|turn_aborted)"/g)].at(-1)?.[1]),
      running: 'esc to interrupt',
    }),
    toolAborted: null,
    offers: Object.freeze({
      resume: true,
      continue: true,
      fork: true,
      compactionMidTurn: 'Codex refuses /compact while a task is in progress, so a message handed in a turn cannot be held across a compaction',
      compactionKeepingReceiver: true,
      restartInProcess: 'Codex starts a new thread at its first prompt, whose SessionStart arms its receiver as the fork case holds; the flow types no command that starts one in the same process',
      abortEndsTurn: true,
      wakeAfterAbort: 'Codex runs nothing queued on an interrupted thread until its user types the next prompt, whether it was queued before the interrupt or after it; neither time nor a further codex queue starts it',
      endOnModelError: 'Codex runs no hook for a turn its model refuses, so its member reads working until its next turn or the turn lease',
      exitRecorded: true,
      tellsUser: true,
      ownerThreads: true,
    }),
    sendNow: [],
  }),
  pi: Object.freeze({
    name: 'pi',
    program: 'pi',
    modelInterface: 'anthropic',
    ready: '/200k (auto)',
    environment: ({ home }) => ({ PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent'), PI_OFFLINE: '1' }),
    seeds: (_folders, { model }) => ({
      '.pi/agent/models.json': JSON.stringify({ providers: { scripted: { baseUrl: model, api: 'anthropic-messages', apiKey: SCRIPTED_MODEL_KEY, models: [{ id: MODEL, contextWindow: 200_000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }),
      '.pi/agent/settings.json': JSON.stringify({ compaction: { keepRecentTokens: 1 } }),
    }),
    review: null,
    doorInstalled: null,
    start: (door) => ['--provider', 'scripted', '--model', MODEL, '-e', path.join(door, 'board-extension.mjs')],
    resume: (session) => ['--session', session],
    continue: () => ['--continue'],
    fork: (session) => ({ args: ['--fork', session] }),
    sandbox: [],
    print: (prompt) => ['-p', prompt],
    firstPrompt: null,
    exit: '/quit',
    restart: '/reload',
    savesUnsentOnExit: true,
    compact: '/compact',
    abort: ['Escape'],
    clearEditor: ['C-c'],
    takesBack: Object.freeze({
      queued: (screen, id) => screen.includes(`Follow-up: Message ${id}`),
      taken: (screen, id) => screen.includes(`Message ${id} on thread`) && !screen.includes(`Follow-up: Message ${id}`),
    }),
    reloadKeepingRun: '/reload',
    compacted: /Compacted from/,
    summarises: null,
    taskEnded: null,
    toolAborted: null,
    offers: Object.freeze({
      resume: true,
      continue: true,
      fork: true,
      compactionMidTurn: 'pi aborts the turn to compact it, so no turn runs across a compaction to keep its run',
      compactionKeepingReceiver: true,
      restartInProcess: true,
      abortEndsTurn: true,
      wakeAfterAbort: true,
      endOnModelError: true,
      exitRecorded: true,
      tellsUser: true,
      ownerThreads: true,
    }),
    sendNow: [],
  }),
  agy: Object.freeze({
    name: 'agy',
    program: 'agy',
    modelInterface: 'gemini',
    ready: '? for shortcuts',
    environment: (_folders, model) => ({ GEMINI_API_KEY: SCRIPTED_MODEL_KEY, GOOGLE_GEMINI_BASE_URL: model }),
    seeds: ({ workspace }, { door }) => ({
      '.gemini/antigravity-cli/settings.json': JSON.stringify({ modelProvider: 'gemini', trustedWorkspaces: [workspace], permissions: { allow: [...agyReceiverAllowed(door), ...SCRIPTED_COMMANDS_ALLOWED(door)] } }),
      '.gemini/antigravity-cli/jetski_state.pbtxt': AGY_ONBOARDED,
      '.gemini/antigravity-cli/cache/onboarding.json': JSON.stringify({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true }),
    }),
    review: null,
    doorInstalled: ({ workspace }) => path.join(workspace, '.agents', 'plugins', 'agent-board'),
    start: () => ['--no-server'],
    resume: (session) => ['--conversation', session],
    continue: () => ['--continue'],
    fork: (session) => ({ args: ['--conversation', session], typed: '/fork', shown: /Forked conversation/ }),
    sandbox: ['servesOnLoopback', 'opensTerminals'],
    print: null,
    firstPrompt: 'hello',
    exit: '/exit',
    restart: null,
    savesUnsentOnExit: false,
    compact: '/compact',
    abort: ['Escape'],
    clearEditor: [],
    takesBack: null,
    reloadKeepingRun: null,
    compacted: /steps summarized/,
    summarises: null,
    taskEnded: null,
    toolAborted: (screen, file) => screen.includes(file) && screen.slice(screen.lastIndexOf(file)).includes('Interrupted'),
    offers: Object.freeze({
      resume: true,
      continue: true,
      fork: true,
      compactionMidTurn: 'agy queues /compact typed while a turn runs until the turn has ended, so no turn runs across a compaction to keep its run',
      compactionKeepingReceiver: true,
      restartInProcess: 'agy starts a new conversation in the same process with /clear as it does with /fork, which the fork case holds, and runs no hook in it until its first prompt',
      abortEndsTurn: 'agy runs no hook when Escape aborts a turn, whether a tool runs or the model is answering, so its member reads working until its next prompt or the turn lease, and a message posted meanwhile waits for that prompt',
      wakeAfterAbort: 'agy runs no hook when Escape aborts a turn, so no receiver is started until its user types the next prompt',
      endOnModelError: true,
      exitRecorded: 'agy runs no hook as it exits, and exiting by /exit or a closed window it ends its background commands with itself, with no signal they can catch, so no receiver is left to record its end, and its member reads offline only where its process can be checked',
      tellsUser: 'agy shows its user nothing a hook prints, neither a systemMessage on exit 0 nor standard error on exit 1, as seen on PreInvocation and PostInvocation; only its model sees a background command\'s output and Stop\'s reason',
      ownerThreads: true,
    }),
    sendNow: [],
  }),
});

/** The rule agy's settings take, as the README tells a user to write it, that lets the receiver command of the plugin in `door`, a path with no single quote in it, run. */
const agyReceiverAllowed = (door) => [`command(node '${path.join(door, 'board-receive.mjs')}')`];

/** The rules that let the scripted model's own commands run in agy: its replies and what it says of a turn through the plugin's `board` and its held tool runs. None covers the receiver. */
const SCRIPTED_COMMANDS_ALLOWED = (door) => [`command(node ${path.join(door, 'board.mjs')} post)`, `command(node ${path.join(door, 'board.mjs')} ask)`, 'command(touch)', 'command(sleep)', 'command([)'];

/** The state agy keeps of its first start, past its welcome and setup, so it starts ready for a prompt. */
const AGY_ONBOARDED = [
  'post_onboarding: {',
  '  completed_steps: POST_ONBOARDING_STEP_TYPE_MANAGER_WELCOME',
  '  completed_steps: POST_ONBOARDING_STEP_TYPE_USAGE_MODE',
  '  completed_steps: POST_ONBOARDING_STEP_TYPE_AGENT_CONFIGURATION',
  '  completed_steps: POST_ONBOARDING_STEP_TYPE_ADD_WORKSPACE',
  '}',
  '',
].join('\n');

/** The folder the Codex door's hooks file names, which the README tells a user to replace with where the door is. */
const CODEX_DOOR_AS_SHIPPED = '/path/to/agent-board/dist/codex-hooks';

/**
 * The Codex door's hooks file `shipped` installed as the README tells a user to: the folder it names
 * replaced with `door`, where the door is.
 *
 * @param {string} shipped the text of the hooks file as the door ships it
 * @param {string} door
 * @returns {string}
 * @throws {Error} where `shipped` does not name the folder to replace, as then no command would run the door
 */
export function codexHooksInstalled(shipped, door) {
  if (!shipped.includes(CODEX_DOOR_AS_SHIPPED)) throw new Error(`the Codex hooks file does not name the folder ${CODEX_DOOR_AS_SHIPPED}, which a user replaces with where the door is`);
  return shipped.replaceAll(CODEX_DOOR_AS_SHIPPED, door);
}

/**
 * Codex's configuration in the test's state: its model the scripted one, reached over the
 * Responses interface at `model`, the workspace trusted, and nothing it would send anywhere else
 * turned on.
 */
function codexConfiguration({ model, workspace }) {
  return [
    `model = ${JSON.stringify(MODEL)}`,
    'model_provider = "scripted"',
    'check_for_update_on_startup = false',
    '[model_providers.scripted]',
    'name = "scripted"',
    `base_url = ${JSON.stringify(`${model}/v1`)}`,
    'wire_api = "responses"',
    `[projects.${JSON.stringify(workspace)}]`,
    'trust_level = "trusted"',
    '[analytics]',
    'enabled = false',
    '[feedback]',
    'enabled = false',
    '[tui]',
    'screen_reader_detection_done = true',
    '',
  ].join('\n');
}

/**
 * The folders of a harness's state under the test's folder `root`: its home, its workspace, its
 * temporary folder, and `programs`, which holds a link to the harness's program, so its door runs
 * the harness's own command by its name, as a user's shell finds it, with no folder of the owner's
 * on the search path.
 */
export function stateFolders(root) {
  return { home: path.join(root, 'home'), workspace: path.join(root, 'workspace'), tmp: path.join(root, 'tmp'), programs: path.join(root, 'programs') };
}

/** The variables a harness takes from the board's environment for its door: where the board is, and the fixtures its commands load. */
const FROM_THE_BOARD = ['BOARD_CONFIG', 'BOARD_STATE', 'BOARD_FORWARDERS_CLOSED', 'NODE_OPTIONS'];

/** The system's folders, found on the search path after the harness's own program and before Node. */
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
  const { home, tmp, programs } = stateFolders(root);
  const fromTheBoard = Object.fromEntries(FROM_THE_BOARD.filter((name) => board[name] !== undefined).map((name) => [name, board[name]]));
  return {
    PATH: [programs, ...SYSTEM_FOLDERS, nodeFolder].join(':'),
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
 * only on macOS, whose sandbox keeps it from the owner's home and off every host but loopback, in a
 * terminal of the test's own (`terminalOn`), and only where it is installed.
 *
 * @param {keyof typeof HARNESS_SETUPS} name
 * @param {{ platform: string, program: string | undefined, terminal: { tmux: string } | { leftOut: string } }} found the
 *   platform, where the harness's program was found, undefined where it was not, and the terminal
 * @returns {{ program: string } | { leftOut: string }}
 */
export function harnessHere(name, { platform, program, terminal }) {
  if (platform !== 'darwin') return { leftOut: `${name} is run only where a sandbox keeps it from the owner's home, on macOS, not on ${platform}` };
  if ('leftOut' in terminal) return { leftOut: `${name} is run in a terminal, and ${terminal.leftOut}` };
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
