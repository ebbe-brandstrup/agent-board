import { builtinModules } from 'node:module';
import globals from 'globals';

const ON_THE_CLOCK = 'Read the time and wait only on the clock you are given (`clock.now()`, `clock.sleep`).';
const IN_A_TEST = 'A test reads no clock: wait for an outcome with `eventually` or `settles` from `test/support/values/watchdog.mjs`, which alone holds the bound on a wait.';

/**
 * The sources of the time, closed rather than listed by the shapes a read takes: the globals that
 * hold a clock or a timer, `globalThis` and `global` through which any of them is reached, the
 * modules that give a timer or a clock, a module loaded past these rules, and the members of any
 * object that read or wait on one. A name the globals give is closed under any alias, since the
 * global itself is refused.
 */
function sourcesOfTime(message) {
  return {
    'no-restricted-globals': ['error', ...['Date', 'performance', 'globalThis', 'global', 'setTimeout', 'setInterval', 'Atomics', 'Intl', 'Temporal'].map((name) => ({ name, message }))],
    'no-restricted-imports': ['error', {
      paths: ['node:timers', 'timers', 'node:timers/promises', 'timers/promises', 'node:perf_hooks', 'perf_hooks', 'node:module', 'module'].map((name) => ({ name, message })),
    }],
    'no-restricted-syntax': ['error',
      { selector: "ImportExpression[source.type!='Literal']", message: `A module loaded by a name made at run time passes these rules. ${message}` },
      { selector: "ImportExpression[source.value=/^(node:)?(timers|perf_hooks|module)(\\u002F|$)/]", message },
      { selector: 'MemberExpression[property.name=/^(hrtime|uptime|getBuiltinModule|timeout|setTimeout|setInterval)$/]', message },
      { selector: 'MemberExpression[computed=true][property.value=/^(hrtime|uptime|getBuiltinModule|timeout|setTimeout|setInterval)$/]', message },
      { selector: 'ObjectPattern > Property[key.name=/^(hrtime|uptime|getBuiltinModule|setTimeout|setInterval)$/]', message },
    ],
    'no-eval': 'error',
    'no-implied-eval': 'error',
    'no-new-func': 'error',
  };
}

const IN_SOURCE = sourcesOfTime(ON_THE_CLOCK);

const STREAMS_OWNED = 'A standard stream is reached only through `src/process-io.mjs`, which makes one on a terminal at the start: one first made later, on a terminal whose owner was killed, opens it again and never returns. Use the `io` a command is given.';

/**
 * The standard streams and the console, refused outside `src/process-io.mjs`, as a member of
 * `process` or `console`, destructured from one, or imported by name from `node:process`. A later
 * block's rule replaces an earlier one's of the same name, so a block that sets its own
 * `no-restricted-imports` for a file in `src/` or `bin/` carries `imports` in it.
 */
const STANDARD_STREAMS = {
  properties: [...['stdin', 'stdout', 'stderr'].map((property) => ({ object: 'process', property, message: STREAMS_OWNED })), { object: 'console', message: STREAMS_OWNED }],
  imports: ['node:process', 'process'].map((name) => ({ name, importNames: ['stdin', 'stdout', 'stderr'], message: STREAMS_OWNED })),
};
const IN_TESTS = sourcesOfTime(IN_A_TEST);

/**
 * The files that change a built-in for a fixture that stops a board command's process at a point of
 * its own: inside a read of the views, before it moves the publication mark, while it holds the
 * record, once a write lands in one of its member's records, or once it finds a new board's folder
 * naming no form.
 */
const STOPS_A_COMMAND = ['test/support/places/local/stop-while-reading.mjs', 'test/support/places/local/stop-before-mark.mjs', 'test/support/places/local/stop-in-record.mjs', 'test/support/places/harness/pause-on-landing.mjs', 'test/support/places/local/stop-at-no-form.mjs'];

/** `IN_TESTS` with `node:module` allowed, for a fixture that carries a changed built-in to the imports already made. */
const IN_TESTS_BUT_MODULE = {
  ...IN_TESTS,
  'no-restricted-imports': ['error', { paths: IN_TESTS['no-restricted-imports'][1].paths.filter(({ name }) => !['node:module', 'module'].includes(name)) }],
};

/**
 * In a fixture, the clock it hands the code under test (`systemClock`, `systemTiming.clock`) is
 * read or waited on by neither its methods nor an alias of them; passing a method to a call, as the
 * board's writes take `now`, is how the code under test is given it. A test that passes the method
 * to a function of its own and calls it there is past this rule; a review is the guard there.
 */
const CLOCK_METHODS_IN_TESTS = [
  { selector: 'MemberExpression[property.name=/^(now|sleep)$/]:not(CallExpression > MemberExpression.arguments)', message: IN_A_TEST },
  { selector: 'MemberExpression[computed=true][property.value=/^(now|sleep)$/]', message: IN_A_TEST },
  { selector: 'ObjectPattern > Property[key.name=/^(now|sleep)$/]', message: IN_A_TEST },
];

/**
 * A unit or door case may run the code under test on a clock it moves itself
 * (`test/support/values/clock.mjs`) and reads that clock freely. The machine's clock reaches a case
 * only to be handed to the code under test, as a fresh id or a record's write takes it; the case
 * calls neither `systemClock`'s methods nor those of `systemTiming.clock`. A case that calls them
 * through an alias is past this rule; a review is the guard there.
 */
const MACHINE_CLOCK_IN_UNIT_TESTS = [
  { selector: "CallExpression > MemberExpression.callee[object.name='systemClock'][property.name=/^(now|sleep)$/]", message: IN_A_TEST },
  { selector: "CallExpression > MemberExpression.callee[object.object.name='systemTiming'][object.property.name='clock'][property.name=/^(now|sleep)$/]", message: IN_A_TEST },
];

/** A process a test starts runs to its end through `runProcess`, or past the call under `startWatched`, which ends it with its test. */
const STARTED_PROCESSES = {
  name: 'node:child_process',
  importNames: ['spawn', 'fork', 'exec', 'execFile'],
  message: 'Start a process through `test/support/places/run-board.mjs`: `runProcess` to its end, or `startWatched` past the call, which ends it with its test.',
};

/** Cases are declared through the watchdog, which ends every case and hook at its limit however the file is run. */
const CASES = { name: 'node:test', message: 'Declare cases and hooks through `test/support/values/watchdog.mjs`, which gives each one the case limit.' };

/** A NATS server is reached through one fixture, whose only bound is the watchdog. */
const NATS_CONNECTIONS = {
  name: '@nats-io/transport-node',
  importNames: ['connect', 'default'],
  message: 'Connect through `test/support/places/nats/administrator.mjs`: the library gives a connection and each request a limit of its own, which fails a case for a server that was only slow.',
};

/**
 * The test module whose work is the time, so the rules on the time do not reach it: the watchdog,
 * which holds the bound on every wait.
 */
const TIME_BY_DESIGN = ['test/support/values/watchdog.mjs'];

/** The values fixtures that read the clock a unit case moves and hands them, so the rules of a unit file hold for them: the machine's clock is refused, and the case's is not. */
const ON_A_CLOCK_OF_THE_CASE = ['test/support/values/submission-door.mjs'];


const STAYS_IN_PROCESS_FILES = 'A unit test, and a fixture under `test/support/values/` that one imports,';
const BUILT_IN = `${STAYS_IN_PROCESS_FILES} imports only the Node built-ins on the list in \`eslint.config.mjs\`, none of which offers a way to write a file, start a process or open a socket beyond the names allowed for it. Test a door in a \`*.integration.mjs\` file, or add a built-in to the list only if it offers none of these.`;
const BUILT_IN_SPELLING = 'Name a Node built-in with its `node:` prefix, the form the list of built-ins a unit test may import is written in.';
const NAMES_CHECKED = `${STAYS_IN_PROCESS_FILES} takes from \`node:fs\` and \`node:fs/promises\` only the names that read a file or a folder, and only by a static import, whose names can be checked; any other name writes, watches, or opens or works on a file descriptor of the caller's, which may be open for writing, and a dynamic import of either module is refused since its names cannot be checked. Test a door that writes in a \`*.integration.mjs\` file.`;
const CASES_ONLY = 'The watchdog takes from `node:test` only the functions that declare cases and hooks, by a static import whose names can be checked; `run` starts test runs in processes of its own.';
const BUILDS_NO_PLACE = `${STAYS_IN_PROCESS_FILES} imports nothing under \`test/support/places/\`, whose fixtures build folders, processes and servers. Take values from a fixture under \`test/support/values/\`, or move the case to a \`*.integration.mjs\` file.`;
const OPENS_A_SOCKET = `${STAYS_IN_PROCESS_FILES} opens no socket, and this global opens one. Test a door that reaches the network in a \`*.integration.mjs\` file.`;
const REACHES_EVERY_GLOBAL = `${STAYS_IN_PROCESS_FILES} names each global it uses, so that a global that opens a socket is seen by name; this reaches every global at once.`;
const LOADED_PAST_THE_LIST = `${STAYS_IN_PROCESS_FILES} loads code by an import with a literal name, the only form the checks on its imports read; this form is not read by them.`;

/**
 * The Node built-ins a unit test and a values fixture may import. Apart from the file system's
 * modules, whose names are limited below, none offers a way to write a file, start a process or open
 * a socket.
 */
const IN_PROCESS_BUILT_INS = ['assert', 'assert/strict', 'buffer', 'crypto', 'events', 'fs', 'fs/promises', 'path', 'path/posix', 'string_decoder', 'timers', 'timers/promises', 'url', 'util'];

/**
 * What a unit file may take from the file system's modules: the names that read by a path, a stream or
 * folder handle for reading included, and nothing that writes, watches, or opens or works on a file
 * descriptor of the caller's, which may be open for writing.
 */
const READING_NAMES = [
  { name: 'node:fs', allowImportNames: ['access', 'accessSync', 'constants', 'createReadStream', 'existsSync', 'lstat', 'lstatSync', 'opendir', 'opendirSync', 'readdir', 'readdirSync', 'readFile', 'readFileSync', 'readlink', 'readlinkSync', 'realpath', 'realpathSync', 'stat', 'statSync', 'statfs', 'statfsSync', 'glob', 'globSync'], message: NAMES_CHECKED },
  { name: 'node:fs/promises', allowImportNames: ['access', 'constants', 'lstat', 'opendir', 'readdir', 'readFile', 'readlink', 'realpath', 'stat', 'statfs', 'glob'], message: NAMES_CHECKED },
];

/** What the watchdog takes from `node:test`: the functions that declare cases and hooks. */
const CASE_DECLARATIONS = { name: 'node:test', allowImportNames: ['after', 'afterEach', 'before', 'beforeEach', 'describe', 'it', 'test'], message: CASES_ONLY };

const escaped = (name) => name.replaceAll('/', '\\u002F');
const bareBuiltIn = `^(${builtinModules.filter((name) => !name.startsWith('node:')).join('|')})$`;
const placesPath = '(^|/)places/';

/**
 * What eslint checks in a unit test and in every fixture under `test/support/values/`: what the file
 * imports and which globals it names. It imports only the listed Node built-ins, takes from a
 * built-in whose names are limited (`named`, the file system's modules among them) only those names
 * and only by a static import, imports nothing under `test/support/places/`, and names no global
 * that opens a socket. This catches the accidental reach for a module that writes, spawns or dials;
 * it is not a sandbox. The refusals of a module named at run time, `require`, `eval` and the
 * process's loaders catch the plain forms of those mistakes and no more. A deliberate way around
 * these checks is for review to hold.
 */
function staysInProcessRules(named) {
  const builtIns = [...IN_PROCESS_BUILT_INS, ...named.map(({ name }) => name.slice('node:'.length))];
  const notListedBuiltIn = `^node:(?!(${[...new Set(builtIns)].join('|')})$)`;
  return {
    'no-restricted-imports': ['error', {
      paths: named,
      patterns: [
        { regex: notListedBuiltIn, message: BUILT_IN },
        { regex: bareBuiltIn, message: BUILT_IN_SPELLING },
        { regex: placesPath, message: BUILDS_NO_PLACE },
      ],
    }],
    'no-restricted-globals': ['error',
      ...['fetch', 'WebSocket', 'EventSource'].map((name) => ({ name, message: OPENS_A_SOCKET })),
      ...['globalThis', 'global'].map((name) => ({ name, message: REACHES_EVERY_GLOBAL })),
      { name: 'require', message: LOADED_PAST_THE_LIST },
    ],
    'no-restricted-syntax': ['error',
      { selector: "ImportExpression[source.type!='Literal']", message: LOADED_PAST_THE_LIST },
      { selector: `ImportExpression[source.value=/${escaped(notListedBuiltIn)}/]`, message: BUILT_IN },
      { selector: `ImportExpression[source.value=/${escaped(bareBuiltIn)}/]`, message: BUILT_IN_SPELLING },
      ...named.map(({ name, message }) => ({ selector: `ImportExpression[source.value='${name}']`, message })),
      { selector: `ImportExpression[source.value=/${escaped(placesPath)}/]`, message: BUILDS_NO_PLACE },
      { selector: "MemberExpression[object.name='process'][property.name=/^(binding|_linkedBinding|dlopen|getBuiltinModule)$/]", message: LOADED_PAST_THE_LIST },
    ],
    'no-eval': 'error',
    'no-implied-eval': 'error',
    'no-new-func': 'error',
  };
}

const STAYS_IN_PROCESS_RULES = staysInProcessRules(READING_NAMES);
const WATCHDOG_STAYS_IN_PROCESS_RULES = staysInProcessRules([...READING_NAMES, CASE_DECLARATIONS]);

/** Rules that refuse a list of things (imports, globals, syntax) are joined; any other rule takes the last setting. */
function joinedRules(...ruleSets) {
  const joined = {};
  for (const rules of ruleSets) {
    for (const [name, setting] of Object.entries(rules)) joined[name] = joinedSetting(name, joined[name], setting);
  }
  return joined;
}

function joinedSetting(name, earlier, later) {
  if (earlier === undefined) return later;
  if (name === 'no-restricted-imports') {
    const [{ paths: earlierPaths = [], patterns: earlierPatterns = [] }, { paths = [], patterns = [] }] = [earlier[1], later[1]];
    return ['error', { paths: [...earlierPaths, ...paths], patterns: [...earlierPatterns, ...patterns] }];
  }
  if (name === 'no-restricted-globals' || name === 'no-restricted-syntax') return ['error', ...earlier.slice(1), ...later.slice(1)];
  return later;
}

/**
 * A flow runs the board through its shipped commands, from `bin/` or the build in `dist/`, and so
 * loads none of the source itself: a flow that called the source would pass with the build broken.
 */
const RUNS_THE_SHIPPED_COMMANDS = {
  'no-restricted-imports': ['error', { patterns: [{ regex: '(^|/)src/', message: 'A flow runs the shipped commands through the fixtures under `test/support/places/`, and imports nothing under `src/`.' }] }],
  'no-restricted-syntax': ['error', { selector: "ImportExpression[source.value=/(^|\\u002F)src\\u002F/]", message: 'A flow runs the shipped commands through the fixtures under `test/support/places/`, and imports nothing under `src/`.' }],
};

const importing = (...paths) => ({ 'no-restricted-imports': ['error', { paths }] });
const refusingSyntax = (...selectors) => ({ 'no-restricted-syntax': ['error', ...selectors] });

const CRASH_SIGNAL = 'A test sends no process a crash signal, which the operating system answers with a crash report; kill a process with `SIGKILL` or `SIGTERM`.';

/** A crash signal named in a string, written as a literal or as the text of a template. */
const SENDS_NO_CRASH_SIGNAL = refusingSyntax(
  { selector: 'Literal[value=/\\bSIG(QUIT|ABRT|SEGV)\\b/]', message: CRASH_SIGNAL },
  { selector: 'TemplateElement[value.cooked=/\\bSIG(QUIT|ABRT|SEGV)\\b/]', message: CRASH_SIGNAL },
);

/** The rules of a block of test files: `ruleSets` joined, and the refusal of a crash signal, which every test file shares. */
const testRules = (...ruleSets) => joinedRules(...ruleSets, SENDS_NO_CRASH_SIGNAL);

/**
 * Four checks. Every name the code and the tests use is defined: a name left behind by a removed
 * function, or a missing import, fails here rather than when the line first runs. What a unit test,
 * and every fixture one may import, imports and which globals it names reach for no module or global
 * that writes, starts a process or dials; review holds a deliberate way around that. And the time is
 * read in one place: the board's code reads and waits on the clock it is given, and the machine's
 * clock is made only in `src/system-clock.mjs`, with `src/time-forms.mjs` turning a time it was given
 * from one form to another; a test reads no clock, waits for an outcome rather than for a time,
 * and starts every process so that it ends with its test, while `test/support/values/watchdog.mjs` alone holds the
 * bound on a wait. And the board's commands reach their standard streams only through
 * `src/process-io.mjs`.
 */
export default [
  { ignores: ['dist/', 'node_modules/'] },
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
    rules: { 'no-undef': 'error', 'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }] },
  },
  {
    files: ['src/**/*.mjs'],
    ignores: ['src/system-clock.mjs', 'src/time-forms.mjs'],
    rules: {
      ...IN_SOURCE,
      'no-restricted-imports': ['error', {
        paths: [...IN_SOURCE['no-restricted-imports'][1].paths, ...STANDARD_STREAMS.imports],
        patterns: [{ group: ['**/system-clock.mjs'], message: 'The machine\'s clock is given to the board at one composition point, `src/process-io.mjs`; read the clock you are given.' }],
      }],
    },
  },
  {
    files: ['src/process-io.mjs'],
    rules: { 'no-restricted-imports': ['error', IN_SOURCE['no-restricted-imports'][1]] },
  },
  {
    files: ['src/time-forms.mjs'],
    rules: {
      'no-restricted-globals': ['error', ...IN_SOURCE['no-restricted-globals'].slice(1).filter(({ name }) => name !== 'Date')],
      'no-restricted-imports': ['error', { paths: [...IN_SOURCE['no-restricted-imports'][1].paths, ...STANDARD_STREAMS.imports] }],
      'no-restricted-syntax': ['error', ...IN_SOURCE['no-restricted-syntax'].slice(1),
        { selector: "MemberExpression[object.name='Date'][property.name!='parse']", message: ON_THE_CLOCK },
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: ON_THE_CLOCK },
        { selector: "CallExpression[callee.name='Date']", message: ON_THE_CLOCK },
      ],
    },
  },
  {
    files: ['src/**/*.mjs', 'bin/**/*.mjs'],
    ignores: ['src/process-io.mjs'],
    rules: { 'no-restricted-properties': ['error', ...STANDARD_STREAMS.properties] },
  },
  {
    files: ['bin/**/*.mjs', 'src/system-clock.mjs'],
    rules: { 'no-restricted-imports': ['error', { paths: STANDARD_STREAMS.imports }] },
  },
  {
    files: ['test/**/*.mjs'],
    ignores: ['test/support/values/watchdog.mjs'],
    rules: testRules(importing(CASES)),
  },
  {
    files: ['test/**/*.mjs'],
    ignores: ['test/**/*.test.mjs', 'test/**/*.integration.mjs', 'test/**/*.flow.mjs', ...TIME_BY_DESIGN, ...ON_A_CLOCK_OF_THE_CASE, 'test/support/places/run-board.mjs', 'test/support/places/local/forwarder-liveness.mjs', ...STOPS_A_COMMAND],
    rules: testRules(IN_TESTS, importing(CASES, STARTED_PROCESSES, NATS_CONNECTIONS), refusingSyntax(...CLOCK_METHODS_IN_TESTS)),
  },
  {
    files: ['test/support/values/**/*.mjs'],
    ignores: [...TIME_BY_DESIGN, ...ON_A_CLOCK_OF_THE_CASE],
    rules: testRules(IN_TESTS, importing(CASES), refusingSyntax(...CLOCK_METHODS_IN_TESTS), STAYS_IN_PROCESS_RULES),
  },
  {
    files: ['test/support/values/watchdog.mjs'],
    rules: testRules(WATCHDOG_STAYS_IN_PROCESS_RULES),
  },
  {
    files: ['test/**/*.test.mjs', ...ON_A_CLOCK_OF_THE_CASE],
    rules: testRules(IN_TESTS, importing(CASES), refusingSyntax(...MACHINE_CLOCK_IN_UNIT_TESTS), STAYS_IN_PROCESS_RULES),
  },
  {
    files: ['test/**/*.integration.mjs'],
    rules: testRules(IN_TESTS, importing(CASES, STARTED_PROCESSES, NATS_CONNECTIONS), refusingSyntax(...MACHINE_CLOCK_IN_UNIT_TESTS)),
  },
  {
    files: ['test/**/*.flow.mjs'],
    rules: testRules(IN_TESTS, importing(CASES, STARTED_PROCESSES, NATS_CONNECTIONS), refusingSyntax(...MACHINE_CLOCK_IN_UNIT_TESTS), RUNS_THE_SHIPPED_COMMANDS),
  },
  {
    /*
     * The watchdog's own cases start a run of `node --test` that `startWatched` does not start: that
     * run shows whether the limits hold, so it ends by a bound of its own rather than by those limits.
     */
    files: ['test/watchdog.integration.mjs'],
    rules: testRules(IN_TESTS, importing(CASES), refusingSyntax(...MACHINE_CLOCK_IN_UNIT_TESTS)),
  },
  {
    /*
     * A file that stops a board command's process changes the built-in file functions that process
     * imports, which only `syncBuiltinESMExports` from `node:module` carries to the imports already
     * made; it reads no clock.
     */
    files: STOPS_A_COMMAND,
    rules: testRules(IN_TESTS_BUT_MODULE, importing(CASES, STARTED_PROCESSES, NATS_CONNECTIONS), refusingSyntax(...CLOCK_METHODS_IN_TESTS)),
  },
  {
    files: ['test/support/places/local/forwarder-liveness.mjs'],
    rules: testRules(IN_TESTS, importing(CASES, STARTED_PROCESSES, NATS_CONNECTIONS)),
  },
  {
    files: ['test/support/places/run-board.mjs'],
    rules: testRules(IN_TESTS, importing(CASES), refusingSyntax(...CLOCK_METHODS_IN_TESTS)),
  },
  {
    files: ['test/support/places/nats/administrator.mjs'],
    rules: testRules(IN_TESTS, importing(CASES, STARTED_PROCESSES), refusingSyntax(...CLOCK_METHODS_IN_TESTS)),
  },
];
