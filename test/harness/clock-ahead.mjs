/**
 * Loaded with `--import` into a receiver's process: once `STAND_IN_CLOCK_AHEAD_AFTER_MS` have passed
 * since the process started, `Date.now` runs `STAND_IN_CLOCK_AHEAD_BY_MS` ahead, so a receiver whose
 * row allows it a longest wait of days reaches that wait within a case. Timers keep real time.
 */
const realNow = Date.now;
const started = realNow();
const after = Number(process.env.STAND_IN_CLOCK_AHEAD_AFTER_MS);
const by = Number(process.env.STAND_IN_CLOCK_AHEAD_BY_MS);
Date.now = () => {
  const now = realNow();
  return now - started >= after ? now + by : now;
};
