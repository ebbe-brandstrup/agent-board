import { randomBytes } from 'node:crypto';
import { fstat } from 'node:fs';
import { lstat, readdir, rename } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { removeIfPresent } from './files.mjs';
import { isLive } from './forwarder-record.mjs';
import { FORWARDER_LOG, isStartOutput, onClaim, onEndBeforeClaim, ownStartOutput, startOutputName } from './start-output.mjs';

/** @returns {string} a name for a new start's output in the board folder (`startOutputName`), of a random id */
export const newStartOutputName = () => startOutputName(randomBytes(6).toString('hex'));

/**
 * Carries out what a forwarder that has claimed the board does with the start outputs in its folder
 * (`onClaim`): its own, found by its standard output, becomes the board's output file, and every
 * other start's is removed. A file already gone is taken as done. Any failure is said on the
 * forwarder's output, by `sayFault`, and goes no further, so keeping an output never ends or holds
 * back a forwarder that holds the lease.
 *
 * @param {string} root the board folder
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault
 */
export async function keptOnClaim(root, sayFault) {
  try {
    const names = await readdir(root);
    const { keep, remove } = onClaim({ own: await ownAmong(root, names), names });
    if (keep !== undefined) await renameIfPresent(path.join(root, keep), path.join(root, FORWARDER_LOG));
    for (const name of remove) await removeIfPresent(path.join(root, name));
  } catch (error) {
    sayFault('the output files of the forwarders started on the board', error);
  }
}

/**
 * Carries out what a forwarder that ended before it claimed the board does with its own start output
 * (`onEndBeforeClaim`). Any failure is said on the forwarder's output, by `sayFault`, and goes no
 * further, so what ended the forwarder is what it ends with; an output left in place is removed by
 * the next forwarder that claims the board.
 *
 * @param {string} root the board folder
 * @param {{ ended: unknown, stopped: boolean, readLease: () => Promise<object | undefined>, now: () => number, sayFault: import('../forwarder/faults-said.mjs').SayFault }} input
 *   what ended it, whether it was its own stop, a read of the board's lease, and the time
 */
export async function keptOnEndBeforeClaim(root, { ended, stopped, readLease, now, sayFault }) {
  try {
    const own = await ownAmong(root, await readdir(root));
    if (own === undefined) return;
    const file = path.join(root, own);
    const lease = await leaseAsRead(readLease, now);
    if (onEndBeforeClaim({ ended, stopped, lease }) === 'keep') await renameIfPresent(file, path.join(root, FORWARDER_LOG));
    else await removeIfPresent(file);
  } catch (error) {
    sayFault('the output file of this forwarder, ended before it claimed the board', error);
  }
}

/** The board's lease as `onEndBeforeClaim` takes it: another's where it is live, as this forwarder holds none before its claim. */
async function leaseAsRead(readLease, now) {
  try {
    return isLive(await readLease(), now()) ? 'anothers' : 'none';
  } catch {
    return 'unreadable';
  }
}

/** The start output among `names` that this process's standard output writes to, where one is. */
async function ownAmong(root, names) {
  const outputs = [];
  for (const name of names.filter(isStartOutput)) {
    const identity = await lstat(path.join(root, name)).catch(() => undefined);
    if (identity !== undefined) outputs.push({ name, dev: identity.dev, ino: identity.ino });
  }
  return ownStartOutput({ stdout: await standardOutput(), outputs });
}

/** The device and inode of this process's standard output, or undefined where it has none to know. */
async function standardOutput() {
  try {
    const { dev, ino } = await promisify(fstat)(1);
    return { dev, ino };
  } catch {
    return undefined;
  }
}

/** Renames `from` to `to`, doing nothing where `from` is gone, as where a forwarder holding the lease removed it. */
async function renameIfPresent(from, to) {
  try {
    await rename(from, to);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}
