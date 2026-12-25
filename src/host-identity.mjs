import { createHash } from 'node:crypto';

/**
 * The name a host gives the processes it records, the same for every process of one machine and one
 * process id space while it runs. It holds nothing that can change while a process lives, such as
 * the machine's network name, which macOS changes as the network does: the machine's id where it has
 * one, otherwise its hostname, as a container's is its id, with the pid namespace beside it on Linux,
 * so two containers of one machine are told apart.
 *
 * A reboot needs no part of its own: the host stays the same and a process's start time, which holds
 * the boot on Linux and the kernel's start time on macOS, tells an ended process from a new one.
 *
 * It is a hash of both with a salt, so the record a board's other members read does not show the
 * machine's id or its name; the salt is no secret, so a reader who already knows both can tell them
 * there. Two machines cloned with one machine id read as one host (TECH_DEBT).
 *
 * A part that could not be read gives no host at all, never a host named from the rest: a machine
 * named one way when its read succeeds and another when it fails would be two hosts, and its
 * processes two processes. The hostname stands in only for a machine that has no id by nature.
 *
 * @param {{ machineId?: string | { unreadable: string }, hostname: string, pidNamespace?: string | { unreadable: string } }} host
 *   `machineId` the machine's own id, IOPlatformUUID on macOS and `/etc/machine-id` on Linux
 *   (`macMachineIdOf`, `linuxMachineIdOf`), undefined or empty where it has none; `pidNamespace`
 *   Linux's `/proc/self/ns/pid` link, undefined elsewhere; either `{ unreadable }` where its read failed
 * @returns {string | undefined} 32 lower-case hexadecimal digits; undefined where a part could not be read
 */
export function hostIdentity({ machineId, hostname, pidNamespace }) {
  if (isUnreadable(machineId) || isUnreadable(pidNamespace)) return undefined;
  const machine = machineId ? `machine ${machineId.trim().toLowerCase()}` : `hostname ${hostname}`;
  return createHash('sha256').update(`agent-board host\n${machine}\n${pidNamespace ?? ''}`).digest('hex').slice(0, 32);
}

const isUnreadable = (part) => typeof part === 'object' && part !== null;

/**
 * Whether two hosts are one, as every comparison of hosts asks it: false where either is missing, as
 * for a process that could not name its host or a forwarder lease with no name.
 *
 * @param {string | undefined} one
 * @param {string | undefined} another
 * @returns {boolean}
 */
export function isSameHost(one, another) {
  return typeof one === 'string' && one === another;
}

/**
 * macOS's machine id from what `ioreg` printed: every Mac has one, so a read that gave none failed.
 *
 * @param {string | undefined} text `ioreg`'s output, undefined where it could not be run
 * @returns {string | { unreadable: string }}
 */
export function macMachineIdOf(text) {
  return platformUuidIn(text ?? '') ?? { unreadable: 'ioreg gave no IOPlatformUUID' };
}

/**
 * Linux's machine id from a read of `/etc/machine-id`: a machine whose file is missing or empty has
 * none, as a container may not; any other failure of the read is no answer.
 *
 * @param {{ text: string } | { code: string }} read the file's text, or the error code its read failed with
 * @returns {string | undefined | { unreadable: string }} undefined where the machine has none
 */
export function linuxMachineIdOf(read) {
  if ('text' in read) return read.text.trim() || undefined;
  return read.code === 'ENOENT' ? undefined : { unreadable: `/etc/machine-id could not be read: ${read.code}` };
}

/**
 * @param {string} text what `ioreg -rd1 -c IOPlatformExpertDevice` prints
 * @returns {string | undefined} the device's `IOPlatformUUID`, undefined where the text holds none
 */
export function platformUuidIn(text) {
  return /"IOPlatformUUID" = "([0-9A-Fa-f-]+)"/.exec(text)?.[1];
}

/**
 * `read` asked at each use until it gives a value, and that value kept from then on, so a read that
 * failed is made again rather than kept.
 *
 * @template T
 * @param {() => T | undefined} read
 * @returns {() => T | undefined}
 */
export function keptOnceKnown(read) {
  let known;
  return () => (known ??= read());
}
