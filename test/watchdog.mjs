/**
 * The one watchdog length for every integration case and every wait a case makes on a process it
 * started, in milliseconds. It is no assertion about the product, which promises no time for
 * anything it does here; it is the longest a case that never reaches its outcome is allowed to hang,
 * so that it fails by name. It is set well beyond any case's normal time, and a loaded machine raises
 * it with the environment variable `BOARD_TEST_WATCHDOG_MS`.
 */
export const WATCHDOG_MS = watchdogFrom(process.env.BOARD_TEST_WATCHDOG_MS);

function watchdogFrom(text) {
  if (text === undefined) return 300_000;
  const ms = Number(text);
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`BOARD_TEST_WATCHDOG_MS is ${JSON.stringify(text)}, not a whole number of milliseconds above zero`);
  return ms;
}
