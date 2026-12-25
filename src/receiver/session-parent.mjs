/**
 * The receiver's session: the process that started it, read when this module is evaluated. A
 * receiver's command imports this module first, so it is read before anything else the process
 * does, and as close to the receiver's start as JavaScript can. This module imports nothing, so
 * nothing is evaluated before it.
 */
const SESSION = process.ppid;

/**
 * @returns {boolean} whether the receiver's session has ended: its parent was already the system's
 *   first process when the receiver started, which takes in a process whose parent has ended, or
 *   its parent is no longer the one it started with
 */
export function sessionEnded() {
  return SESSION === 1 || process.ppid !== SESSION;
}

/** @returns {number} the process id of the receiver's session, its parent when it started */
export function sessionProcessId() {
  return SESSION;
}
