import globals from 'globals';

const TIMER_MODULES = ['node:timers', 'node:timers/promises', 'timers', 'timers/promises'];
const TIMER_FUNCTIONS = ['setTimeout', 'setInterval'];

/** The reads of the machine's time. A part of the board is given a clock and reads the time through it. */
const CLOCK_READS = [
  { object: 'Date', property: 'now', message: 'Read the time from the clock you are given (`clock.now()`).' },
  { object: 'performance', property: 'now', message: 'Read the time from the clock you are given (`clock.now()`).' },
  { object: 'AbortSignal', property: 'timeout', message: 'Wait on the clock you are given (`clock.sleep`), not on a timer of your own.' },
  ...TIMER_FUNCTIONS.map((property) => ({ object: 'globalThis', property, message: 'Wait on the clock you are given (`clock.sleep`), not on a timer of your own.' })),
];

const NOW_WITHOUT_AN_ARGUMENT = {
  selector: "NewExpression[callee.name='Date'][arguments.length=0]",
  message: 'A `new Date()` with no argument reads the machine\'s time; read it from the clock you are given and make the date from that.',
};

const TIMER_IMPORTS = {
  paths: TIMER_MODULES.map((name) => ({ name, message: 'Wait on the clock you are given (`clock.sleep`), not on a timer of your own.' })),
};

const TIMER_GLOBALS = [{ name: 'performance', message: 'Read the time from the clock you are given (`clock.now()`).' }, ...TIMER_FUNCTIONS.map((name) => ({ name, message: 'Wait on the clock you are given (`clock.sleep`), not on a timer of your own.' }))];

/** A fixed pause in a case stands in for an event it does not name; wait for the outcome instead. */
const FIXED_SLEEP = {
  selector: "CallExpression[callee.name='sleep']",
  message: 'A fixed sleep stands in for an event. Wait for the outcome (`eventually`) or for a later delivery (`afterAPass`).',
};

/**
 * Two checks. Every name the code and the tests use is defined: a name left behind by a removed
 * function, or a missing import, fails here rather than when the line first runs. And the time is
 * read in one place: the board's code reads and waits on the clock it is given, and the machine's
 * clock is made only in `src/system-clock.mjs`; an integration or contract case asserts what
 * happened, never how long it took, and waits for an outcome, never for a fixed time.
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
    ignores: ['src/system-clock.mjs'],
    rules: {
      'no-restricted-properties': ['error', ...CLOCK_READS],
      'no-restricted-syntax': ['error', NOW_WITHOUT_AN_ARGUMENT],
      'no-restricted-imports': ['error', TIMER_IMPORTS],
      'no-restricted-globals': ['error', ...TIMER_GLOBALS],
    },
  },
  {
    files: ['test/contract/**/*.mjs', 'test/*.integration.mjs'],
    rules: {
      'no-restricted-properties': ['error', ...CLOCK_READS],
      'no-restricted-syntax': ['error', NOW_WITHOUT_AN_ARGUMENT, FIXED_SLEEP],
      'no-restricted-imports': ['error', TIMER_IMPORTS],
      'no-restricted-globals': ['error', ...TIMER_GLOBALS],
    },
  },
];
