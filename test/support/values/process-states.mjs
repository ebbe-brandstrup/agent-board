/**
 * Whether a process is stopped, as by SIGSTOP, given the state the system reports for each of its
 * threads, or for the process as a whole where the system stops it whole. A stopped thread's state
 * begins with `T`. Linux stops a process's threads one by one, as each next runs, so a process one
 * of whose threads still runs is not stopped, whatever its first thread's state says.
 *
 * @param {string[]} states each thread's state, as `ps -o stat=` gives it
 * @returns {boolean} true only where there is a state and every one is stopped; false for none,
 *   as for a process that has ended
 */
export function stoppedInEveryThread(states) {
  return states.length > 0 && states.every((state) => state.startsWith('T'));
}
