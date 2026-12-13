import { readFileSync, statSync } from 'node:fs';

/**
 * Loaded with `--import` into a receiver's process: once the file `STAND_IN_CLOCK_FILE` names a time,
 * in milliseconds since the epoch, `Date.now` reads that time at the moment the file was written and
 * runs on from it at real speed. Every receiver of a session reads the same file, so they share one
 * clock, moved once. A case moves it to a time it derives from what the board recorded, as the
 * receiver's arming, so the move does not depend on how long the receiver took to start. Timers keep
 * real time.
 */
const realNow = Date.now;
const file = process.env.STAND_IN_CLOCK_FILE;
let offset;
Date.now = () => {
  offset ??= movedBy();
  return realNow() + (offset ?? 0);
};

/** How far the file moved the clock, never back; undefined until it names a time. */
function movedBy() {
  try {
    const time = Number(readFileSync(file, 'utf8'));
    return Number.isFinite(time) && time > 0 ? Math.max(0, Math.round(time - statSync(file).mtimeMs)) : undefined;
  } catch {
    return undefined;
  }
}
