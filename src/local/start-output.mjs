import { BoardRefusal } from '../refusal.mjs';

/**
 * Who owns the output of a forwarder a command started, and what becomes of it.
 *
 * A start's output is a file in the board folder that the starter makes and launches its forwarder
 * onto, under a name of its own kind (`startOutputName`), and never touches again. The forwarder that
 * writes it is its one owner: once it claims the board it makes its output the board's output file,
 * `forwarder.log`, and removes every other start's, all of them of no use while its lease is live
 * (`onClaim`); and one that ends before it claims keeps its output as the board's only where its
 * refusal is worth telling and no other forwarder holds the board (`onEndBeforeClaim`). A start's
 * output is never a crashed write's temporary, so its age never decides who removes it.
 */

/** The file in the board folder that holds the output of the latest forwarder that kept its own there. */
export const FORWARDER_LOG = 'forwarder.log';

const START_ID = /^[0-9a-f]{12}$/;
const START_OUTPUT = /^\.forwarder\.log\.start-[0-9a-f]{12}$/;

/**
 * @param {string} id the start's own id: twelve lowercase hexadecimal digits, as six random bytes give
 * @returns {string} the name of the start's output in the board folder, which no listing of the
 *   folder's files reports
 * @throws {TypeError} for any other id
 */
export function startOutputName(id) {
  if (typeof id !== 'string' || !START_ID.test(id)) throw new TypeError(`a start's id is twelve lowercase hexadecimal digits, not ${JSON.stringify(id)}`);
  return `.${FORWARDER_LOG}.start-${id}`;
}

/** @returns {boolean} whether `name` is a start's output, as `startOutputName` names one */
export const isStartOutput = (name) => START_OUTPUT.test(name);

/**
 * @param {{ stdout: { dev: number, ino: number } | undefined, outputs: { name: string, dev: number, ino: number }[] }} input
 *   the device and inode of the forwarder's standard output, where it could be known, and the files
 *   in the board folder with theirs
 * @returns {string | undefined} the start output the forwarder writes to; none where its standard
 *   output is not one, as for a forwarder run by hand with its output elsewhere
 */
export function ownStartOutput({ stdout, outputs }) {
  if (stdout === undefined) return undefined;
  return outputs.find(({ name, dev, ino }) => isStartOutput(name) && dev === stdout.dev && ino === stdout.ino)?.name;
}

/**
 * What a forwarder that has claimed the board does with the start outputs in its folder.
 *
 * @param {{ own: string | undefined, names: string[] }} input its own start output, where it has
 *   one, and the names in the board folder
 * @returns {{ keep: string | undefined, remove: string[] }} `keep`, its own, to become the board's
 *   output file; `remove`, every other start output. Other names are left alone.
 */
export function onClaim({ own, names }) {
  return { keep: own, remove: names.filter((name) => isStartOutput(name) && name !== own) };
}

/**
 * What a forwarder that ends before it claims the board does with its own start output. It keeps it as
 * the board's output file where it was refused for a reason of its own, so that refusal or fault is
 * told for one forwarder lease. It removes it where it lost to another forwarder, or another's lease
 * is live as it ends, since the winner's output file must not be replaced and the refusal tells
 * nothing while a forwarder holds the board; and where it was stopped, as its output then holds no
 * refusal, only that it was asked to end. A lease that cannot be read counts as no other's: no
 * forwarder can claim a lease nobody can read, so keeping the output replaces no winner's, and it
 * tells whoever reads it why the board has no forwarder.
 *
 * @param {{ ended: unknown, stopped: boolean, lease: 'anothers' | 'none' | 'unreadable' }} input
 *   what ended it; whether that was its own stop; and the board's lease as read just before: live
 *   and another's, not live, or not readable
 * @returns {'keep' | 'remove'}
 */
export function onEndBeforeClaim({ ended, stopped, lease }) {
  const lostToAnother = ended instanceof BoardRefusal && ended.code === 'forwarder-running';
  return stopped || lostToAnother || lease === 'anothers' ? 'remove' : 'keep';
}
