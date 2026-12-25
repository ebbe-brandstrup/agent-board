/**
 * The harness process a door or a receiver serves, above the shells that wrap its command.
 *
 * A harness runs a hook's command through a shell, `/bin/sh -c '<command>'`. macOS's shell runs the
 * last command in its own place, so the command's parent is the harness; Linux's `dash` runs it as a
 * child, so the command's parent is a shell that lives only as long as the command does. A door
 * therefore takes as its harness the first process above it that is not a shell wrapping a command.
 * A shell started without a command, as a person's terminal starts one, is the harness: a receiver
 * run by hand serves the shell it was typed into.
 */

/** The shells a harness may wrap a command in, by their program's name. */
const SHELLS = new Set(['sh', 'dash', 'bash', 'zsh', 'ash', 'ksh', 'mksh']);
/** The most wrapper shells a harness's command is looked through, so a table that loops ends. */
export const MOST_WRAPPERS = 8;

/** The options of the listed shells that take the next argument as their value, so it is no operand. */
const OPTIONS_WITH_A_VALUE = new Set(['--rcfile', '--init-file']);

/**
 * @param {string[]} args a process's arguments, its program first
 * @returns {boolean} whether the process is a shell given something to run: an operand after its
 *   options and their values, which is the command of `-c` or `-lc`, or a script; a shell given
 *   only options and their values, such as `-o vi`, `-O extglob` or `--rcfile x`, is one a person
 *   types into, and is not
 */
export function isWrapperShell([program = '', ...args]) {
  if (!SHELLS.has(program.split('/').at(-1))) return false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (!/^[-+]/.test(arg)) return true;
    if (arg.startsWith('--')) at += OPTIONS_WITH_A_VALUE.has(arg) ? 1 : 0;
    else if (/[oO]$/.test(arg)) at += 1;
  }
  return false;
}

/**
 * @param {number} parent the door's parent process id
 * @param {(pid: number) => Promise<{ ppid: number, args: string[] } | undefined>} readProcess a
 *   process's parent and arguments, undefined where it cannot be read
 * @returns {Promise<{ harness: number, wrappers: { pid: number, ppid: number }[] }>} the harness
 *   process, and each wrapper shell from the door's parent up to it, with the parent each had. The
 *   system's first process is a harness like any other, as in a container whose harness is its first
 *   process. A process that cannot be read, or one past `MOST_WRAPPERS`, is taken as the harness.
 */
export async function harnessAbove(parent, readProcess) {
  const wrappers = [];
  let pid = parent;
  for (let seen = await readProcess(pid); isLookedThrough(seen, wrappers); seen = await readProcess(pid)) {
    wrappers.push({ pid, ppid: seen.ppid });
    pid = seen.ppid;
  }
  return { harness: pid, wrappers };
}

function isLookedThrough(seen, wrappers) {
  return seen !== undefined && isWrapperShell(seen.args) && seen.ppid >= 1 && wrappers.length < MOST_WRAPPERS;
}

/**
 * The process the harness started to run a door: the outermost shell wrapping the door's command,
 * or the door itself where none does. Its start is when the harness ran the hook, which a shell
 * that runs the command as its child, as `dash` does, delays by however long it waits to be run.
 *
 * @param {{ wrappers: { pid: number }[] }} above as `harnessAbove` answers
 * @param {number} door the door's own process id
 * @returns {number}
 */
export function startedByTheHarness({ wrappers }, door) {
  return wrappers.at(-1)?.pid ?? door;
}
