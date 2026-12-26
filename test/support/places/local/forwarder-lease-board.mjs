import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { ownFoldersOf } from '../../../../src/local/board-folders.mjs';
import { writeInBoard } from './board-writes.mjs';
import { boardFolderInThisForm } from '../../../../src/local/folder-opening.mjs';
import { isLive, readForwarderLease } from '../../../../src/local/forwarder-record.mjs';
import { writeIntoOutbox } from '../../../../src/local/outbox.mjs';
import { postRequest, requestFileName, serialiseRequest } from '../../../../src/forwarder/requests.mjs';
import { BoardId } from '../../../../src/ids.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { timingOf } from '../../../../src/timing.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { virtualClock } from '../../values/clock.mjs';
import { scratchFolders } from '../scratch.mjs';

/** The board the forwarder lease and idle cases run a forwarder on, and the leases they run it with. */

const newScratch = scratchFolders('board-forwarder-lease-');
export const LEASE_MS = 1000;
export const IDLE_MS = 500;
export const WATCH_MS = 20;
/**
 * How long a post waits for its outcome, as the critic and the other member never listen. A forwarder
 * stays while a post waits, so it is the time a case's run takes before its idle end: about a hundred
 * of the forwarder's looks. It outlasts the longest pass a case stretches, 1.2 times the forwarder
 * lease, so a post's outcome lands in a pass after the one that records it.
 */
export const UNDELIVERABLE_MS = 2 * LEASE_MS;
export const builder = MemberId.parse('run/builder');
export const critic = MemberId.parse('run/critic');

/**
 * A board folder named this build's form, whose grants let the builder address the critic and the
 * other member, and the timing a case runs it on, on `clock`, which states each lease a run waits on.
 */
export async function boardOf({ clock = virtualClock() } = {}) {
  const root = path.join(await newScratch(), 'board');
  const folder = boardFolder(root);
  await boardFolderInThisForm(root, () => 0);
  await writeInBoard(root, path.join(folder.grants, 'members.json'), JSON.stringify({ members: { 'run/builder': { address: ['run/critic', 'run/other'] }, 'run/critic': {}, 'run/other': {} } }), () => 0);
  return { root, folder, clock, timing: timingOf({ forwarder: LEASE_MS, undeliverable: UNDELIVERABLE_MS }, clock) };
}

/** The holder of the board's forwarder lease where it is live at `now`; undefined where none is. */
export const liveHolderAt = async (folder, now) => {
  const lease = await readForwarderLease(folder);
  return isLive(lease, now) ? lease.holder : undefined;
};

/** The builder's post to `to`, the critic by default, as the outbox file name and text a command writes. */
function aPost(to = critic) {
  const name = requestFileName({ message: BoardId.fresh(systemClock) });
  return { name, text: serialiseRequest(postRequest({ to, text: `to ${to}` })) };
}

/** Writes the builder's post to `to` into its outbox, as its command does. */
export async function writePost(folder, to = critic) {
  const post = aPost(to);
  await writeIntoOutbox(await ownFoldersOf(folder, builder), post, { now: () => 0 });
  return post;
}
