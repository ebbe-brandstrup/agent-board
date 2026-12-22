import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { promisify } from 'node:util';

/**
 * A harness process is named by its host, its process id and the start time its host reports for
 * it, so an id the system has given to another program since is told apart. The start time is the
 * host's own text, compared for equality and never read as a time: on macOS the kernel's start time
 * to the microsecond, on Linux the boot's id with the start time in ticks since that boot.
 *
 * @typedef {import('./member-record.mjs').HarnessProcess} HarnessProcess
 * @typedef {{ running: true, startedAt: string } | { running: false } | { unreadable: string }} Observation
 *   what this host says of a process id: a process running under it since `startedAt`, none, or
 *   that it cannot say, and why
 * @typedef {{ host: string, observe: (pid: number) => Promise<Observation>, readsStartTimes: boolean }} Host this host's name,
 *   how it reads a process id, and whether it reads start times at all, as only some platforms do
 */

/**
 * Where macOS's `struct kinfo_proc` (`<sys/sysctl.h>`) holds what is read of a process, and its size.
 * Its first member, `kp_proc`, is a `struct extern_proc` (`<sys/proc.h>`): `p_un.__p_starttime`, a
 * `struct timeval` (seconds as 8 bytes, then microseconds as 4), is at its start, `p_stat` at 36 and
 * `p_pid` at 40. The reader's own entry is looked for in every table, so a table laid out otherwise
 * is answered unreadable rather than read as holding no process.
 */
const KINFO_PROC = Object.freeze({ size: 648, startSeconds: 0, startMicroseconds: 8, state: 36, pid: 40 });
/** macOS's `SZOMB` (`<sys/proc.h>`): a process that has ended and whose parent has not yet collected it. */
const MACOS_ZOMBIE = 5;
/**
 * The place of the start time (field 22 of Linux's `/proc/<pid>/stat`) among the fields after the
 * state (field 3), which are read after the command's name, since that name may hold spaces.
 */
const LINUX_START_AFTER_STATE = 22 - 3 - 1;
/** The values of `/proc`'s `hidepid` that hide other users' processes, so a missing one is not an ended one. */
const HIDING = /(?:^|,)hidepid=(?:2|invisible|4|ptraceable)(?:,|$)/;
const run = promisify(execFile);

/**
 * The process id this host reads for a recorded harness process: its own, where the process was
 * recorded on this host; undefined where none is recorded or it was recorded on another host, which
 * no reader here can check.
 *
 * @param {HarnessProcess | undefined} recorded
 * @param {string} host this host's name
 * @returns {number | undefined}
 */
export function pidToObserve(recorded, host) {
  return recorded !== undefined && recorded.host === host ? recorded.pid : undefined;
}

/**
 * Whether a recorded harness process lives, as a reader on `host` that observed its process id
 * answers it.
 *
 * @param {HarnessProcess | undefined} recorded undefined where the record names no harness process
 * @param {{ host: string, observed: Observation }} reading
 * @returns {'alive' | 'gone' | 'unknown'} `alive` where the id runs with the recorded start time;
 *   `gone` where no process runs under it, or one with another start time does; `unknown` where no
 *   process is recorded, the reader is on another host (`pidToObserve`), or it cannot read the id's
 *   start time
 */
export function harnessLivesGiven(recorded, { host, observed }) {
  if (pidToObserve(recorded, host) === undefined || 'unreadable' in observed) return 'unknown';
  return observed.running && observed.startedAt === recorded.startedAt ? 'alive' : 'gone';
}

/**
 * @param {Buffer} table every process's `struct kinfo_proc`, as `sysctl -b kern.proc` prints them
 * @param {number} pid
 * @param {number} self the reading process's own id, which a table read as laid out here holds
 * @returns {Observation} the process's start time as `<seconds>.<microseconds>`; not running where
 *   the table does not hold the id or holds it ended; unreadable where the table is not whole
 *   entries or holds no entry for `self`
 */
export function observedInKernProc(table, pid, self) {
  if (table.length % KINFO_PROC.size !== 0) return { unreadable: `the process table is not whole ${KINFO_PROC.size}-byte entries` };
  const entries = Array.from({ length: table.length / KINFO_PROC.size }, (_, index) => index * KINFO_PROC.size);
  if (!entries.some((at) => table.readInt32LE(at + KINFO_PROC.pid) === self)) return { unreadable: 'the process table holds no entry for the process reading it' };
  const at = entries.find((entry) => table.readInt32LE(entry + KINFO_PROC.pid) === pid);
  if (at === undefined || table.readUInt8(at + KINFO_PROC.state) === MACOS_ZOMBIE) return { running: false };
  const microseconds = String(table.readInt32LE(at + KINFO_PROC.startMicroseconds)).padStart(6, '0');
  return { running: true, startedAt: `${table.readBigInt64LE(at + KINFO_PROC.startSeconds)}.${microseconds}` };
}

/**
 * @param {string | undefined} stat the text of `/proc/<pid>/stat`, undefined where there is none
 * @param {string} bootId the text of `/proc/sys/kernel/random/boot_id`
 * @param {{ othersHidden?: boolean }} [proc] whether `/proc` hides other users' processes
 *   (`hidesOtherUsersProcesses`)
 * @returns {Observation} the start time as `<boot id>:<ticks>`; not running where there is no stat,
 *   unless `/proc` hides other users' processes, which makes a missing stat unreadable, or where the
 *   stat says the process has ended; unreadable where the stat has no start time
 */
export function observedInProcStat(stat, bootId, { othersHidden = false } = {}) {
  if (stat === undefined) return othersHidden ? { unreadable: "/proc hides other users' processes" } : { running: false };
  const [state, ...fields] = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
  const ticks = fields[LINUX_START_AFTER_STATE];
  if (ticks === undefined || !/^\d+$/.test(ticks)) return { unreadable: 'the process stat holds no start time' };
  return state === 'Z' ? { running: false } : { running: true, startedAt: `${bootId.trim()}:${ticks}` };
}

/**
 * @param {string} mountinfo the text of `/proc/self/mountinfo`
 * @returns {boolean} whether `/proc` is mounted with a `hidepid` that hides other users' processes
 */
export function hidesOtherUsersProcesses(mountinfo) {
  return mountinfo.split('\n').some((line) => {
    const fields = line.split(' ');
    return fields[4] === '/proc' && fields.some((field) => HIDING.test(field));
  });
}

/**
 * The identity this host gives a process id, as a receiver records its harness process.
 *
 * @param {number} pid
 * @param {Host} [here] this host, by default
 * @returns {Promise<HarnessProcess | undefined>} undefined where no process runs under the id, or
 *   this host cannot read its start time
 */
export async function processIdentity(pid, here = THIS_HOST) {
  const observed = await here.observe(pid);
  return 'startedAt' in observed ? Object.freeze({ host: here.host, pid, startedAt: observed.startedAt }) : undefined;
}

/**
 * Whether a recorded harness process lives, read on this host (`harnessLivesGiven`). A process id is
 * read only where `pidToObserve` names one.
 *
 * @param {HarnessProcess | undefined} recorded
 * @param {Host} [here] this host, by default
 * @returns {Promise<'alive' | 'gone' | 'unknown'>}
 */
export async function harnessLives(recorded, here = THIS_HOST) {
  const pid = pidToObserve(recorded, here.host);
  const observed = pid === undefined ? { unreadable: 'not recorded on this host' } : await here.observe(pid);
  return harnessLivesGiven(recorded, { host: here.host, observed });
}

/**
 * @param {string | undefined} stat the text of Linux's `/proc/<pid>/stat`, undefined where there is none
 * @param {string | undefined} cmdline the text of `/proc/<pid>/cmdline`: its arguments, each ended by a NUL
 * @returns {{ ppid: number, args: string[] } | undefined} the process's parent and its arguments;
 *   undefined where either file is missing
 */
export function processInProcFiles(stat, cmdline) {
  if (stat === undefined || cmdline === undefined) return undefined;
  const [, ppid] = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
  return { ppid: Number(ppid), args: cmdline.split('\0').filter((arg) => arg !== '') };
}

/**
 * @param {string} line what `ps -o ppid=,args= -p <pid>` prints for one process
 * @returns {{ ppid: number, args: string[] } | undefined} its parent, and its arguments split at
 *   spaces, which `ps` joins them with; undefined where it printed nothing
 */
export function processInPsLine(line) {
  const [ppid, ...args] = line.trim().split(/\s+/);
  return ppid === '' || ppid === undefined ? undefined : { ppid: Number(ppid), args };
}

/** How each platform reads a process's parent and arguments; any other platform cannot. */
const PROCESS_READERS = {
  darwin: async (pid) => processInPsLine((await run('/bin/ps', ['-o', 'ppid=,args=', '-p', String(pid)]).catch(() => ({ stdout: '' }))).stdout),
  linux: async (pid) => processInProcFiles(await textOrUndefined(`/proc/${pid}/stat`), await textOrUndefined(`/proc/${pid}/cmdline`)),
};

/**
 * @param {number} pid
 * @returns {Promise<{ ppid: number, args: string[] } | undefined>} the process's parent and
 *   arguments on this host; undefined where it is gone, or this host cannot read them
 */
export async function readProcess(pid) {
  try {
    return await PROCESS_READERS[process.platform]?.(pid);
  } catch {
    return undefined;
  }
}

/** How each platform reads a process id; any other platform cannot. */
const OBSERVERS = {
  darwin: async (pid) => observedInKernProc((await run('/usr/sbin/sysctl', ['-b', 'kern.proc'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 })).stdout, pid, process.pid),
  linux: async (pid) => observedInProcStat(await textOrUndefined(`/proc/${pid}/stat`), await readFile('/proc/sys/kernel/random/boot_id', 'utf8'), {
    othersHidden: hidesOtherUsersProcesses(await readFile('/proc/self/mountinfo', 'utf8')),
  }),
};

/** This host: its name, and its platform's way of reading a process id. */
export const THIS_HOST = Object.freeze({
  host: hostname(),
  readsStartTimes: Object.hasOwn(OBSERVERS, process.platform),
  observe: async (pid) => {
    const observe = OBSERVERS[process.platform];
    if (observe === undefined) return { unreadable: `a process's start time is not read on ${process.platform}` };
    try {
      return await observe(pid);
    } catch (error) {
      return { unreadable: error?.message ?? String(error) };
    }
  },
});

async function textOrUndefined(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ESRCH') return undefined;
    throw error;
  }
}
