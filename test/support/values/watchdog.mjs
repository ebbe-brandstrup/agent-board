import { after as nodeAfter, afterEach as nodeAfterEach, before as nodeBefore, beforeEach as nodeBeforeEach, describe as nodeDescribe, it as nodeIt, test as nodeTest } from 'node:test';
import { setTimeout as later } from 'node:timers';
import { setTimeout as pause } from 'node:timers/promises';
import { allInTurn } from './in-turn.mjs';

/**
 * The bound on how long the tests wait, and the one place in the tests that reads a clock.
 *
 * The product promises no time for anything a test waits on, so no wait carries a limit of its
 * own. Every wait for an outcome goes through `eventually`, which gives up after the watchdog,
 * `WATCHDOG_MS`, naming what it waited for and the last value it saw. Every case and hook is
 * declared through this module's `test`, `describe` and hooks, which end it at `CASE_LIMIT_MS`,
 * so a case that hangs outside any wait ends too, however its file is run. Once a file's cases have
 * ended, its process ends within the watchdog, whatever a case or a failed cleanup left holding it,
 * and every process it started through `startWatched` ends with it. The cleanups a case registers
 * with its context's `after`, and the `after` hooks of one suite or of the file, all run, in the order
 * they were registered, whatever one of them does (`allInTurn`). Each of these bounds holds as
 * long as the event loop gets a turn: a loop that never gives it one holds the process past any
 * timer, and only whoever runs the file can end it. None is an assertion about the product: the
 * watchdog is set well beyond any wait's normal length, and a loaded machine raises it with the
 * environment variable `BOARD_TEST_WATCHDOG_MS`.
 */
export const WATCHDOG_MS = watchdogFrom(process.env.BOARD_TEST_WATCHDOG_MS);

/**
 * The longest a case or hook runs. It is a multiple of the watchdog, so a wait that never ends
 * fails by its own bound, naming its subject, before the case's limit ends the case unnamed.
 */
const CASE_LIMIT_MS = 4 * WATCHDOG_MS;

const PROBE_EVERY_MS = 20;

let casesEnded = false;

/** The failures of suites' `after` hooks, which this file's cases-ended hook fails the file with. */
const failedTeardowns = [];

/** The file's own `after` hooks, which this file's cases-ended hook runs. */
const fileCleanups = [];

/**
 * Ends the test file's process, failing and naming what still holds it, where it is still running
 * `WATCHDOG_MS` after its cases have ended: a timer, a socket or a child process a case or a failed
 * cleanup left behind. It runs the file's own top-level `after` hooks, within that time, so they are
 * ended at the watchdog together rather than each at `CASE_LIMIT_MS`.
 * Its cases have ended where `node:test` says they have, at its first top-level `after` hook, which
 * this module registers as it is loaded; `node --test-force-exit` ends a run at the same point. It
 * also fails the file with every suite's `after` hook that failed (`countedAfter`), once the file's
 * own have run, since `node:test` runs no hook after one that fails. Ending the process closes the
 * lifeline of every process it started (`startWatched` in `test/support/places/run-board.mjs`), so
 * those end too.
 */
nodeAfter((context) => {
  casesEnded = true;
  later(endHeldProcess, WATCHDOG_MS).unref();
  const failWithTheSuites = () => {
    if (failedTeardowns.length > 0) throw new AggregateError(failedTeardowns, "a suite's teardown failed");
  };
  return allInTurn([...fileCleanups.map((cleanup) => () => cleanup(context)), failWithTheSuites]);
});

function endHeldProcess() {
  const holders = process.getActiveResourcesInfo().join(', ');
  process.stderr.write(`the watchdog ended this test file's process, still held ${WATCHDOG_MS} ms after its cases ended, by: ${holders}\n`, () => process.exit(1));
}

/** The signal of a wait that belongs to no one case, such as a fixture's start or its teardown; the watchdog alone ends it. */
export const NO_CASE = new AbortController().signal;

function watchdogFrom(text) {
  if (text === undefined) return 300_000;
  const ms = Number(text);
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`BOARD_TEST_WATCHDOG_MS is ${JSON.stringify(text)}, not a whole number of milliseconds above zero`);
  return ms;
}

/**
 * Probes until a value holds. The wait ends when `signal` aborts, as the runner aborts it when its
 * test ends, or when the watchdog lapses; a probe that never settles is given up on the same way.
 *
 * @param {AbortSignal} signal the test's signal
 * @param {() => Promise<T> | T} probe
 * @param {(value: T) => boolean} holds
 * @param {string} [what] what the wait is for, as the failure names it; the source of `holds` where absent
 * @returns {Promise<T>} the first probed value that holds
 * @throws {TypeError} where `signal` is not an `AbortSignal`
 * @throws {Error} naming `what` and the last value probed, once the watchdog lapses or `signal` aborts
 * @template T
 */
export async function eventually(signal, probe, holds, what = holds.toString()) {
  const { ending, watchdog } = endingOf(signal);
  let last;
  try {
    for (;;) {
      ending.throwIfAborted();
      last = await settledBefore(ending, probe());
      if (holds(last)) return last;
      await pause(PROBE_EVERY_MS, undefined, { signal: ending });
    }
  } catch (error) {
    if (!ending.aborted) throw error;
    throw new Error(`${whyEnded(watchdog)}: ${what}; the last value probed was ${JSON.stringify(last)}`, { cause: error });
  }
}

/**
 * Waits for `promise` to settle, as `eventually` waits for a value to hold.
 *
 * @param {AbortSignal} signal the test's signal
 * @param {Promise<T>} promise
 * @param {string} what what the wait is for, as the failure names it
 * @returns {Promise<T>} what `promise` resolves to
 * @throws what `promise` rejects with; an error naming `what` once the watchdog lapses or `signal` aborts first
 * @template T
 */
export async function settles(signal, promise, what) {
  const { ending, watchdog } = endingOf(signal);
  try {
    return await settledBefore(ending, promise);
  } catch (error) {
    if (!ending.aborted) throw error;
    throw new Error(`${whyEnded(watchdog)}: ${what}`, { cause: error });
  }
}

/** `ending` aborts when the test's signal does or when `watchdog`, the wait's own bound, lapses, whichever is first. */
function endingOf(signal) {
  if (!(signal instanceof AbortSignal)) throw new TypeError("a wait takes the test's signal first, so the test's end stops it");
  const watchdog = AbortSignal.timeout(WATCHDOG_MS);
  return { ending: AbortSignal.any([signal, watchdog]), watchdog };
}

function whyEnded(watchdog) {
  return watchdog.aborted ? `this did not happen within the watchdog's ${WATCHDOG_MS} ms` : 'the case ended before this happened';
}

/** `value` once it settles, or a rejection with the abort's reason once `signal` aborts first. */
async function settledBefore(signal, value) {
  let onAbort;
  const aborted = new Promise((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const settling = Promise.resolve(value);
  settling.catch(() => {});
  try {
    return await Promise.race([settling, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * `node:test`'s case or hook function `declare`, with every case or hook it declares ended at
 * `CASE_LIMIT_MS`. A case does not set its own `timeout`: the limit is this module's alone. A case
 * or hook declared after the file's cases have ended, as one is that a top-level `await` puts after
 * a case already declared, would run while the watchdog ends the file, so it is refused. A top-level
 * `await` before the file's first case is fine.
 */
function limited(declare, partsOf) {
  const declared = (...args) => declare(...withCaseLimit(args, partsOf));
  for (const variant of ['skip', 'todo', 'only']) {
    if (typeof declare[variant] === 'function') declared[variant] = (...args) => declare[variant](...withCaseLimit(args, partsOf));
  }
  return declared;
}

function refuseOnceCasesEnded() {
  if (casesEnded) throw new Error("a case or hook was declared after the file's cases had ended; declare every case before any top-level `await` that follows one");
}

function withCaseLimit(args, partsOf) {
  refuseOnceCasesEnded();
  const { leading, given, trailing } = partsOf(args);
  if (Object.hasOwn(given, 'timeout')) throw new Error("a case or hook takes the watchdog's limit; it does not set a `timeout` of its own");
  return [...leading, { ...given, timeout: CASE_LIMIT_MS }, ...trailing];
}

/** A case's options come after its name, where it has one, and before its function. */
function caseParts(args) {
  const named = typeof args[0] === 'string' ? 1 : 0;
  const hasOptions = typeof args[named] === 'object' && args[named] !== null;
  return { leading: args.slice(0, named), given: hasOptions ? args[named] : {}, trailing: args.slice(hasOptions ? named + 1 : named) };
}

/** A hook's options come after its function. */
const hookParts = ([run, given = {}]) => ({ leading: [run], given, trailing: [] });

/**
 * What registers the cleanups of one case or one suite, each run in the order they were registered
 * whatever the ones before it did. `node:test` alone leaves out every one after the first that fails.
 *
 * @param {(run: (...args: unknown[]) => Promise<void>) => void} declareHook declares the one hook they all
 *   run in, called at the first of them
 * @returns {(cleanup: Function) => void}
 */
function cleanupsTogether(declareHook) {
  let cleanups;
  return (cleanup) => {
    if (cleanups === undefined) {
      cleanups = [];
      declareHook((...args) => allInTurn(cleanups.map((each) => () => each(...args))));
    }
    cleanups.push(cleanup);
  };
}

/** The case function `run`, given its context with an `after` that runs every cleanup the case registers. */
function cleaningUpWhole(run) {
  return function runCase(context) {
    const declareHook = context.after.bind(context);
    context.after = cleanupsTogether((hook) => declareHook(hook, { timeout: CASE_LIMIT_MS }));
    return run.call(this, context);
  };
}

/** A case's parts, its function given a context as `cleaningUpWhole` gives it. */
function cleaningCaseParts(args) {
  const { leading, given, trailing } = caseParts(args);
  return { leading, given, trailing: trailing.map((run) => cleaningUpWhole(run)) };
}

const afterOfOneSuite = () => cleanupsTogether(limited((run, options) => nodeAfter(countedAfter(run), options), hookParts));
/** Registers an `after` hook of the suite whose cases are being declared, or of the file outside every suite. */
let afterHere = (cleanup) => { fileCleanups.push(cleanup); };

/** A suite's parts, its function run with the `after` hooks it declares kept apart from those around it. */
function suiteParts(args) {
  const { leading, given, trailing } = caseParts(args);
  return { leading, given, trailing: trailing.map((declareCases) => function declareSuite(...handed) {
    const around = afterHere;
    afterHere = afterOfOneSuite();
    try {
      return declareCases.apply(this, handed);
    } finally {
      afterHere = around;
    }
  }) };
}

/**
 * The `after` hook `run`, whose failure the file's cases-ended hook throws again. `node:test`
 * reports a failed `after` of a `describe` but leaves it out of the run's failures and exit status,
 * so a suite's teardown that finds what the suite left running would otherwise pass the gate.
 */
function countedAfter(run) {
  return async function hook(...args) {
    try {
      return await run.apply(this, args);
    } catch (error) {
      failedTeardowns.push(error);
      throw error;
    }
  };
}

export const test = limited(nodeTest, cleaningCaseParts);
export const it = limited(nodeIt, cleaningCaseParts);
export const describe = limited(nodeDescribe, suiteParts);
export const before = limited(nodeBefore, hookParts);
/** Declares an `after` hook, which runs whatever the ones declared before it in the same suite, or in the file, did. */
export const after = (run) => {
  refuseOnceCasesEnded();
  afterHere(run);
};
export const beforeEach = limited(nodeBeforeEach, hookParts);
export const afterEach = limited(nodeAfterEach, hookParts);

/**
 * Declares cases each of which builds on the state the one before it left, as a flow's cases do on
 * one session. Once a case has failed or run out of time, each later one is left out at once,
 * naming the case that failed, so a run reports the first failure rather than its consequences.
 * Called inside a `describe`; returns the `test` its cases are declared with, which takes a case's
 * name, its options where it has any, as `node:test` does, and its function.
 */
export function casesInOrder() {
  let failed;
  afterEach((context) => {
    if (!context.passed) failed ??= context.name;
  });
  return (name, ...rest) => {
    const run = rest.at(-1);
    const options = rest.length > 1 ? rest[0] : {};
    return test(name, options, async (context) => (failed === undefined ? run(context) : context.skip(`left out, as "${failed}" failed before it`)));
  };
}
