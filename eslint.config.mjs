import globals from 'globals';

const ON_THE_CLOCK = 'Read the time and wait only on the clock you are given (`clock.now()`, `clock.sleep`).';
const IN_A_TEST = 'A test reads no clock: wait for an outcome with `eventually` or `settles` from `test/watchdog.mjs`, which alone holds the bound on a wait.';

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
const IN_TESTS = sourcesOfTime(IN_A_TEST);

/**
 * In a test beside the unit cases, the clock the test hands the code under test (`systemClock`, `systemTiming.clock`) is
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
 * A unit case runs on a clock it moves itself (`test/clock.mjs`) and reads that clock freely. The
 * machine's clock reaches a unit case only to be handed to the code under test, as a fresh id or a
 * record's write takes it; the case calls neither `systemClock`'s methods nor those of
 * `systemTiming.clock`. A case that calls them through an alias is past this rule; a review is the
 * guard there.
 */
const MACHINE_CLOCK_IN_UNIT_TESTS = [
  { selector: "CallExpression > MemberExpression.callee[object.name='systemClock'][property.name=/^(now|sleep)$/]", message: IN_A_TEST },
  { selector: "CallExpression > MemberExpression.callee[object.object.name='systemTiming'][object.property.name='clock'][property.name=/^(now|sleep)$/]", message: IN_A_TEST },
];

/** A process a test starts runs to its end through `runProcess`, or past the call under `startSupervised`, which ends it with its test. */
const STARTED_PROCESSES = {
  name: 'node:child_process',
  importNames: ['spawn', 'fork', 'exec', 'execFile'],
  message: 'Start a process through `test/run-board.mjs`: `runProcess` to its end, or `startSupervised` past the call, which ends it with its test.',
};

/** Cases are declared through the watchdog, which ends every case and hook at its limit however the file is run. */
const CASES = { name: 'node:test', message: 'Declare cases and hooks through `test/watchdog.mjs`, which gives each one the case limit.' };

/**
 * The test modules whose work is the time, so the rules on the time do not reach them: the watchdog,
 * which holds the bound on every wait; the in-memory board of the receiver's unit cases, which keeps
 * a virtual clock of its own; the programs that stand in for a harness, which keep running and move
 * a receiver's clock ahead; and the stand-in networks that delay or cut what passes through them.
 */
const TIME_BY_DESIGN = ['test/watchdog.mjs', 'test/receiver/memory-board.mjs', 'test/harness/**', 'test/nats/latency-proxy.mjs', 'test/nats/cutting-proxy.mjs'];

const [, IN_TESTS_IMPORTS] = IN_TESTS['no-restricted-imports'];
const [, ...IN_TESTS_SYNTAX] = IN_TESTS['no-restricted-syntax'];

/**
 * Two checks. Every name the code and the tests use is defined: a name left behind by a removed
 * function, or a missing import, fails here rather than when the line first runs. And the time is
 * read in one place: the board's code reads and waits on the clock it is given, and the machine's
 * clock is made only in `src/system-clock.mjs`, with `src/time-forms.mjs` turning a time it was given
 * from one form to another; a test reads no clock, waits for an outcome rather than for a time,
 * and starts every process so that it ends with its test, while `test/watchdog.mjs` alone holds the
 * bound on a wait.
 */
export default [
  { ignores: ['dist/', 'node_modules/'] },
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
    rules: { 'no-undef': 'error' },
  },
  {
    files: ['src/**/*.mjs'],
    ignores: ['src/system-clock.mjs', 'src/time-forms.mjs'],
    rules: {
      ...IN_SOURCE,
      'no-restricted-imports': ['error', {
        ...IN_SOURCE['no-restricted-imports'][1],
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
      'no-restricted-imports': IN_SOURCE['no-restricted-imports'],
      'no-restricted-syntax': ['error', ...IN_SOURCE['no-restricted-syntax'].slice(1),
        { selector: "MemberExpression[object.name='Date'][property.name!='parse']", message: ON_THE_CLOCK },
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: ON_THE_CLOCK },
        { selector: "CallExpression[callee.name='Date']", message: ON_THE_CLOCK },
      ],
    },
  },
  {
    files: ['test/**/*.mjs'],
    ignores: ['test/watchdog.mjs'],
    rules: { 'no-restricted-imports': ['error', { paths: [CASES] }] },
  },
  {
    files: ['test/**/*.mjs'],
    ignores: ['test/**/*.test.mjs', ...TIME_BY_DESIGN, 'test/run-board.mjs', 'test/supervisor.mjs', 'test/local/forwarder-liveness.mjs', 'test/local/stop-while-reading.mjs', 'test/local/stop-before-mark.mjs'],
    rules: {
      ...IN_TESTS,
      'no-restricted-imports': ['error', { paths: [...IN_TESTS_IMPORTS.paths, CASES, STARTED_PROCESSES] }],
      'no-restricted-syntax': ['error', ...IN_TESTS_SYNTAX, ...CLOCK_METHODS_IN_TESTS],
    },
  },
  {
    files: ['test/**/*.test.mjs'],
    rules: {
      ...IN_TESTS,
      'no-restricted-imports': ['error', { paths: [...IN_TESTS_IMPORTS.paths, CASES, STARTED_PROCESSES] }],
      'no-restricted-syntax': ['error', ...IN_TESTS_SYNTAX, ...MACHINE_CLOCK_IN_UNIT_TESTS],
    },
  },
  {
    /*
     * The watchdog's own cases start a run of `node --test` that the supervisor does not hold: that
     * run shows whether the limits hold, so it ends by a bound of its own rather than by those limits.
     */
    files: ['test/watchdog.test.mjs'],
    rules: { 'no-restricted-imports': ['error', { paths: [...IN_TESTS_IMPORTS.paths, CASES] }] },
  },
  {
    /*
     * The module a case loads into a board command's process to stop it inside a read changes the
     * built-in file functions that process imports, which only `syncBuiltinESMExports` from
     * `node:module` carries to the imports already made; it reads no clock.
     */
    files: ['test/local/stop-while-reading.mjs', 'test/local/stop-before-mark.mjs'],
    rules: {
      ...IN_TESTS,
      'no-restricted-imports': ['error', { paths: [...IN_TESTS_IMPORTS.paths.filter(({ name }) => !['node:module', 'module'].includes(name)), CASES, STARTED_PROCESSES] }],
      'no-restricted-syntax': ['error', ...IN_TESTS_SYNTAX, ...CLOCK_METHODS_IN_TESTS],
    },
  },
  {
    files: ['test/local/forwarder-liveness.mjs'],
    rules: { ...IN_TESTS, 'no-restricted-imports': ['error', { paths: [...IN_TESTS_IMPORTS.paths, CASES, STARTED_PROCESSES] }] },
  },
  {
    files: ['test/run-board.mjs', 'test/supervisor.mjs'],
    rules: {
      ...IN_TESTS,
      'no-restricted-imports': ['error', { paths: [...IN_TESTS_IMPORTS.paths, CASES] }],
      'no-restricted-syntax': ['error', ...IN_TESTS_SYNTAX, ...CLOCK_METHODS_IN_TESTS],
    },
  },
];
