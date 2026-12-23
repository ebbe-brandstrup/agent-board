import assert from 'node:assert/strict';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { isLive, readForwarderLease } from '../../../../src/local/forwarder-record.mjs';
import { nextLook } from '../../../../src/local/forwarder-starting.mjs';
import { timingOf } from '../../../../src/timing.mjs';
import { isStartOutput } from '../../../../src/local/start-output.mjs';
import { readViews } from '../../../../src/local/view-reads.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { eventually } from '../../values/watchdog.mjs';
import { MEMBERS } from '../../values/members.mjs';
import { liveForwarderRecords } from './forwarder-liveness.mjs';
import { boardProcesses } from './started-forwarders.mjs';
import { isRunning } from '../run-board.mjs';

/*
 * What the cases of a forwarder a local board's command started wait for and look at: the
 * forwarders that hold the board's lease or run in its folder, a post to the critic and its delivery,
 * the critic's views read in the case's process, which starts no forwarder, and the starts a
 * starter has not yet answered.
 */

/** The pids the live lease records of a board name. */
export const leasedPids = async (board) => (await liveForwarderRecords(boardFolder(board.folder).forwarders)).map(({ pid }) => Number(pid));

/**
 * Waits until the board folder has exactly one process running in it; resolves to its pid. It waits
 * first, in this process, for the event, one live lease record, and only then lists the processes,
 * which takes a process of its own, again only while a forwarder that lost the lease is still ending.
 */
async function theOneProcess(signal, board) {
  const [leased] = await eventually(signal, () => leasedPids(board), (pids) => pids.length === 1, 'one live lease record names a forwarder');
  const [running] = await eventually(signal, () => boardProcesses(board.folder), (pids) => pids.length === 1, `one forwarder process runs in the board folder, the lease's ${leased} or another`);
  return running;
}

/** Waits until the board folder has exactly one process running in it, and that process holds the board's live lease; resolves to its pid. A lease that lapses on a loaded machine is live again once its holder renews it. */
export async function theOneForwarder(signal, board) {
  await theOneProcess(signal, board);
  const processesAndHolders = async () => ({ running: await boardProcesses(board.folder), leased: await leasedPids(board) });
  const { running: [running] } = await eventually(signal, processesAndHolders, ({ running, leased }) => running.length === 1 && leased.length === 1 && running[0] === leased[0], 'the one forwarder process holds the live lease');
  return running;
}

/** Waits until a forwarder other than `first` holds the board's live lease; resolves to its pid. */
export async function successorOf(signal, board, first) {
  const [successor] = await eventually(signal, () => leasedPids(board), ([leased]) => leased !== undefined && leased !== first, `a successor of ${first} holds the lease`);
  return successor;
}

/** Posts to the critic as the builder. */
export const postOn = (board, text) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text]);

/** Posts to the critic and waits until the post is delivered, whether it was answered recorded or queued. */
export async function postDelivered(signal, board, text) {
  const { status, value } = await postOn(board, text);
  assert.equal(status, 0, JSON.stringify(value));
  await eventually(signal, async () => (await board.run(['facts', value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', `the post '${text}' is delivered`);
}

/** The pid of the forwarder that last held the board's lease, which names it still once it has let the lease go. */
export const lastHolder = async (board) => Number((await readForwarderLease(boardFolder(board.folder))).pid);

/** The posts the critic received, as the views' pages hold them. */
export const CRITICS_POSTS = { records: 'posts', of: 'recipient', member: MemberId.parse(MEMBERS.critic) };

/** The ids of the critic's unread, read from the views in this process, which starts no forwarder. */
export const criticsUnread = async (folder) => (await readViews(folder, (views) => views.head(CRITICS_POSTS.member))).unread.map(String).sort();

/** A fixture of this folder loaded into a board's commands, by `--import`, and the file in `scratch` it names the process it acts on in. */
export const fixtureIn = (scratch, name, variable) => {
  const marker = path.join(scratch, 'marker');
  return { marker, env: { NODE_OPTIONS: `--import=${new URL(`./${name}`, import.meta.url).href}`, [variable]: marker } };
};
/** The process id a fixture wrote in its marker, once one has. */
export const markedPid = (signal, marker) => eventually(signal, () => readFile(marker, 'utf8').catch(() => ''), (text) => text !== '', 'a forwarder takes the fixture\'s marker').then(Number);

/** The start outputs in the board folder: each stays there until its forwarder claims the board, or ends before it, and keeps or removes it. */
export const startOutputsLeft = async (board) => (await readdir(board.folder)).filter(isStartOutput);

/**
 * Whether the starter of the held forwarder still looks for it, as the starter's own rule decides
 * (`nextLook`), from what this observes of the board: the board's lease, live by the starter's own
 * reading of it; whether the held forwarder has ended; when its start began, as the start output was
 * made; the time now; and the forwarder lease the board's configuration sets. The times are the ones
 * the file system gives the start output and a fresh file in `scratch`, so a case that asks this as
 * a command answers shows that the command did not wait out the start.
 *
 * @returns {Promise<{ looks: boolean, observed: object }>} `looks`, the rule's answer, and what it was asked with
 */
export async function starterStillLooks({ board, held, scratch }) {
  const [output] = await startOutputsLeft(board);
  const made = output === undefined ? undefined : await stat(path.join(board.folder, output));
  const now = await aFreshFilesTime(scratch);
  const lease = await readForwarderLease(boardFolder(board.folder));
  const observed = {
    live: isLive(lease, now) ? lease : undefined,
    ended: !(await isRunning(await held.pid())),
    startedAt: made === undefined ? -Infinity : made.birthtimeMs || made.mtimeMs,
    now,
    lease: await configuredForwarderLease(board),
  };
  return { looks: nextLook(observed) !== undefined, observed };
}

/** The time the file system gives a file made now in `scratch`. */
async function aFreshFilesTime(scratch) {
  const fresh = path.join(scratch, 'a fresh file');
  await writeFile(fresh, '');
  return (await stat(fresh)).mtimeMs;
}

/** The forwarder lease the board's configuration sets, the board's default where it sets none. */
async function configuredForwarderLease(board) {
  const { leases } = JSON.parse(await readFile(board.envOf().BOARD_CONFIG, 'utf8'));
  return timingOf(leases, undefined).leases.forwarder;
}

/**
 * Ends the held forwarder that a port opened in this process started, then waits until its process
 * has gone, so the start that launched it, which goes on in this process past the port's answer, has
 * only reads of the board folder left, and the folder is the case's to remove.
 */
export async function heldStartEnded(signal, held) {
  const pid = await held.pid();
  await held.close();
  if (pid !== undefined) await eventually(signal, () => isRunning(pid), (running) => !running, 'the held forwarder has ended');
}

/**
 * Resolves once more than `length` milliseconds have passed since `file` was made, as the times the
 * file system gives a fresh file in `scratch` show, so a case waits out a lease on the machine's own
 * clock without reading it.
 */
export async function pastSinceMade(signal, file, scratch, length) {
  const { birthtimeMs, mtimeMs } = await stat(file);
  const made = birthtimeMs || mtimeMs;
  const fresh = path.join(scratch, 'a fresh file');
  const freshTime = async () => {
    await writeFile(fresh, '');
    return (await stat(fresh)).mtimeMs;
  };
  await eventually(signal, freshTime, (now) => now - made > length, `${length} ms have passed since ${path.basename(file)} was made`);
}

/** The first line a stream gives, or all it gave where it ended before a line did. */
export async function firstLine(stream) {
  let text = '';
  for await (const chunk of stream) {
    text += chunk;
    if (text.includes('\n')) return text.split('\n')[0];
  }
  return text;
}
