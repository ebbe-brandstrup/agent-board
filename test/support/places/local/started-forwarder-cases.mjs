import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { readForwarderLease } from '../../../../src/local/forwarder-record.mjs';
import { FORWARDER_LOG } from '../../../../src/local/forwarder-starter.mjs';
import { readViews } from '../../../../src/local/view-reads.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { eventually } from '../../values/watchdog.mjs';
import { MEMBERS } from '../../values/members.mjs';
import { liveForwarderRecords } from './forwarder-liveness.mjs';
import { boardProcesses } from './started-forwarders.mjs';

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

/** The output files of the forwarder starts the board's starters have not yet answered: each is renamed or removed once its start has. */
export const unansweredStarts = async (board) => (await readdir(board.folder)).filter((name) => name.startsWith(`.${FORWARDER_LOG}.`));

/**
 * Ends the held forwarder that a port opened in this process started, then waits until the start
 * that launched it has ended too. That start goes on in this process past the port's answer, and its
 * last write in the board folder is to rename or remove its output, so the folder is the case's to
 * remove only once no start is unanswered.
 */
export async function heldStartEnded(signal, held, board) {
  await held.close();
  await eventually(signal, () => unansweredStarts(board), (starts) => starts.length === 0, 'the start of the held forwarder has kept or removed its output, once the forwarder has ended');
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
