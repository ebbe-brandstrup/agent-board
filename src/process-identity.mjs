import { shaped } from './shape.mjs';
import { isSameHost } from './host-identity.mjs';

const HARNESS_PROCESS = { host: 'text', pid: 'positive-integer', startedAt: 'text' };
const REFUSAL = { code: 'bad-record', what: 'a harness process' };

/**
 * A harness process's identity: its host, its process id and the start time its host reports for
 * it, so an id the system has given to another program since is told apart. This module is the one
 * place that says what the identity holds and when two are the same; every record that names a
 * process holds it in this shape and compares it here.
 *
 * @typedef {Readonly<{ host: string, pid: number, startedAt: string }>} HarnessProcess
 */

/**
 * @param {unknown} value
 * @returns {HarnessProcess} a frozen copy of the value
 * @throws {BoardRefusal} `bad-record` for a value that is not a host, a process id above 0 and a start time
 */
export function harnessProcessOf(value) {
  return Object.freeze(shaped(value, HARNESS_PROCESS, REFUSAL));
}

/**
 * @param {HarnessProcess | undefined} one
 * @param {HarnessProcess | undefined} another
 * @returns {boolean} whether both name a process, and it is the same one: the same host, process id
 *   and start time
 */
export function isSameProcess(one, another) {
  return one !== undefined && another !== undefined && isSameHost(one.host, another.host) && one.pid === another.pid && one.startedAt === another.startedAt;
}

/**
 * @param {HarnessProcess | undefined} one
 * @param {HarnessProcess | undefined} another
 * @returns {boolean} whether the two may be the same process: they are, or either is unknown
 */
export function mayBeSameProcess(one, another) {
  return one === undefined || another === undefined || isSameProcess(one, another);
}
