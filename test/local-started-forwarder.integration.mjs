import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import { once } from 'node:events';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { readForwarderLease, takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemTiming } from './support/values/clock.mjs';
import path from 'node:path';
import { hostname } from 'node:os';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardProcesses, signalAll } from './support/places/local/started-forwarders.mjs';
import { entryHeldAtRelease } from './support/places/local/held-at-release.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { heldForwarderEnv } from './support/places/local/held-forwarder.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { readOutbox } from '../src/local/outbox.mjs';
import { parseRequestFileName } from '../src/forwarder/requests.mjs';
import { readLastPage, readViews } from '../src/local/view-reads.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardId } from '../src/ids.mjs';
import { FORWARDER_LOG } from '../src/local/forwarder-starter.mjs';
import { agyPluginPath, commandPath } from './support/places/commands.mjs';
import { isRunning, isStopped, runBoard, runCommand, runProcess, startWatched, valueOf } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { frameShown } from './support/values/frames.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

const newScratch = scratchFolders('board-started-');

/** The pids the live lease records of a board name. */
const leasedPids = async (board) => (await liveForwarderRecords(boardFolder(board.folder).forwarders)).map(({ pid }) => Number(pid));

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
async function theOneForwarder(signal, board) {
  await theOneProcess(signal, board);
  const processesAndHolders = async () => ({ running: await boardProcesses(board.folder), leased: await leasedPids(board) });
  const { running: [running] } = await eventually(signal, processesAndHolders, ({ running, leased }) => running.length === 1 && leased.length === 1 && running[0] === leased[0], 'the one forwarder process holds the live lease');
  return running;
}

/** Waits until a forwarder other than `first` holds the board's live lease; resolves to its pid. */
async function successorOf(signal, board, first) {
  const [successor] = await eventually(signal, () => leasedPids(board), ([leased]) => leased !== undefined && leased !== first, `a successor of ${first} holds the lease`);
  return successor;
}

const postOn = (board, text) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text]);

/** Posts to the critic and waits until the post is delivered, whether it was answered recorded or queued. */
async function postDelivered(signal, board, text) {
  const { status, value } = await postOn(board, text);
  assert.equal(status, 0, JSON.stringify(value));
  await eventually(signal, async () => (await board.run(['facts', value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', `the post '${text}' is delivered`);
}

/** The pid of the forwarder that last held the board's lease, which names it still once it has let the lease go. */
const lastHolder = async (board) => Number((await readForwarderLease(boardFolder(board.folder))).pid);

/** The posts the critic received, as the views' pages hold them. */
const CRITICS_POSTS = { records: 'posts', of: 'recipient', member: MemberId.parse(MEMBERS.critic) };

/** The ids of the critic's unread, read from the views in this process, which starts no forwarder. */
const criticsUnread = async (folder) => (await readViews(folder, (views) => views.head(CRITICS_POSTS.member))).unread.map(String).sort();

/** A fixture loaded into a board's commands, by `--import`, and the file it names the process it acts on in. */
const fixtureIn = async (name, variable) => {
  const marker = path.join(await newScratch(), 'marker');
  return { marker, env: { NODE_OPTIONS: `--import=${new URL(`./support/places/local/${name}`, import.meta.url).href}`, [variable]: marker } };
};
/** The process id a fixture wrote in its marker, once one has. */
const markedPid = (signal, marker) => eventually(signal, () => readFile(marker, 'utf8').catch(() => ''), (text) => text !== '', 'a forwarder takes the fixture\'s marker').then(Number);

/** The output files of the forwarder starts the board's starters have not yet answered: each is renamed or removed once its start has. */
const unansweredStarts = async (board) => (await readdir(board.folder)).filter((name) => name.startsWith(`.${FORWARDER_LOG}.`));

/**
 * Ends the held forwarder that a port opened in this process started, then waits until the start
 * that launched it has ended too. That start goes on in this process past the port's answer, and its
 * last write in the board folder is to rename or remove its output, so the folder is the case's to
 * remove only once no start is unanswered.
 */
async function heldStartEnded(signal, held, board) {
  await held.close();
  await eventually(signal, () => unansweredStarts(board), (starts) => starts.length === 0, 'the start of the held forwarder has kept or removed its output, once the forwarder has ended');
}

describe('a command that finds no forwarder starts one', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.allowForwarders();
  });
  afterEach(() => board.close());

  const logLines = async () => (await readFile(path.join(board.folder, FORWARDER_LOG), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

  test('many commands begun at once leave one live lease and one forwarder process running, the one that holds it', async ({ signal }) => {
    const answers = await Promise.all(Array.from({ length: 8 }, (_, index) => postOn(board, `at once ${index}`)));
    for (const answer of answers) assert.ok(answer.status === 0 && (typeof answer.value.thread === 'string' || answer.value.queued === 'no-forwarder'), JSON.stringify(answer));
    const posted = answers.map(({ value }) => value.id).sort();
    await eventually(signal, () => criticsUnread(boardFolder(board.folder)), (unread) => unread.length === posted.length && unread.every((id, index) => id === posted[index]), 'every post is delivered');
    await theOneForwarder(signal, board);
  });

  test("the started forwarder's output file says what it forwards, and what the grants it decides by leave out", async ({ signal }) => {
    await board.writeGrantsText('broken', '{ not json');
    await postOn(board, 'start one');
    const lines = await eventually(signal, logLines, (said) => said.some((line) => line.grants !== undefined));
    assert.deepEqual(lines[0], { forwarding: board.folder });
    assert.deepEqual(lines.find((line) => line.grants !== undefined).grants.faults.map(({ table }) => table), ['broken.json']);
  });

  test("a board's first operation on a member's record starts a forwarder, as every other operation does", async ({ signal }) => {
    assert.deepEqual(await boardProcesses(board.folder), [], 'no forwarder runs before the operation');
    await board.port().memberState(MemberId.parse(MEMBERS.critic));
    assert.equal((await leasedPids(board)).length, 1, 'a forwarder holds the lease once the operation has answered');
    await theOneForwarder(signal, board);
  });

  test('a forwarder that ends idle is started again by the next command, which is delivered and not queued', async ({ signal }) => {
    const idle = await newLocalBoard({ leases: { idle: 3000 } });
    try {
      await idle.grant(GRANTS);
      await idle.allowForwarders();
      assert.equal((await postOn(idle, 'one')).value.queued, undefined);
      const started = await lastHolder(idle);
      await eventually(signal, () => isRunning(started), (running) => !running, 'the forwarder ends once the board has been idle for its idle lease');
      assert.deepEqual(await liveForwarderRecords(boardFolder(idle.folder).forwarders), []);
      assert.equal((await postOn(idle, 'two')).value.queued, undefined);
      assert.notEqual(await lastHolder(idle), started);
    } finally {
      await idle.close();
    }
  });

  test('a forwarder started by the receiver of the agy plugin, run as a hook, outlives the hook and its process group', async ({ signal }) => {
    const hook = String.raw`const { spawn } = require('node:child_process');
const child = spawn(process.execPath, [process.argv[1], '--as', process.argv[2], '--harness', 'pi', '--session', 's', '--timeout', '600000'], { detached: true, stdio: 'ignore' });
console.log(child.pid);
process.stdin.resume();`;
    const standIn = await startWatched(process.execPath, ['-e', hook, path.join(agyPluginPath(), 'board-receive.mjs'), MEMBERS.critic], { env: board.envOf(), stdio: ['pipe', 'pipe', 'inherit'] });
    let group;
    try {
      group = Number(await firstLine(standIn.child.stdout));
      const forwarder = await theOneForwarder(signal, board);
      assert.ok(await isRunning(group), 'the receiver the hook started still runs');
      process.kill(-group, 'SIGKILL');
      await eventually(signal, () => isRunning(group), (running) => !running, 'the hook is gone');
      assert.ok(await isRunning(forwarder), 'the forwarder runs on');
    } finally {
      if (Number.isInteger(group)) signalAll([-group], 'SIGKILL');
      await standIn.stop();
    }
  });
});

describe('a post whose forwarder stops making progress after its request is written', () => {
  test('is delivered by another forwarder once the stopped one lapses', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 2000 } });
    const acceptedAndDelivered = async (answer) => {
      assert.ok(answer.status === 0 && (typeof answer.value.thread === 'string' || answer.value.queued === 'no-forwarder'), JSON.stringify(answer));
      await eventually(signal, async () => (await board.run(['facts', answer.value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', `${answer.value.id} is delivered`);
    };
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      await acceptedAndDelivered(await postOn(board, 'starts the first'));
      const first = await theOneForwarder(signal, board);
      await board.pauseForwarders();
      await acceptedAndDelivered(await postOn(board, 'made while the first is stopped and its lease still live'));
      await successorOf(signal, board, first);
    } finally {
      await board.close();
    }
  });
});

describe('a forwarder stopped inside a renewal of its lease', () => {
  test('holds back no successor: a post made while it is stopped is delivered, by another forwarder', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 2000 } });
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { marker, env } = await fixtureIn('stop-in-renewal.mjs', 'BOARD_STOP_IN_RENEWAL_MARKER');
      const started = valueOf(await runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'starts the first'], { ...board.envOf(), ...env }));
      assert.equal(started.status, 0, JSON.stringify(started));
      const first = await markedPid(signal, marker);
      await eventually(signal, () => isStopped(first), Boolean, 'the first forwarder stops inside a renewal of its lease, having claimed the board');
      const answer = await postOn(board, 'made while the first is stopped inside its renewal');
      assert.ok(answer.status === 0 && (typeof answer.value.thread === 'string' || answer.value.queued === 'no-forwarder'), JSON.stringify(answer));
      await eventually(signal, async () => (await board.run(['facts', answer.value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', 'the post made while the first is stopped is delivered');
      await successorOf(signal, board, first);
      assert.ok(await isStopped(first), 'the first is still stopped');
    } finally {
      await board.close();
    }
  });
});

/** Publishes a post to the critic, stops the forwarder, and removes the one version of the page that holds the post, so the page is damaged. */
async function damageTheCriticsPage(signal, board) {
  await board.start();
  await postDelivered(signal, board, 'on the page before it is damaged');
  await board.stop();
  const place = path.join(boardFolder(board.folder).views.source(CRITICS_POSTS), '1');
  const version = (await readdir(place, { recursive: true })).find((name) => name.endsWith('.json'));
  await rm(path.join(place, version));
}

/** The ids of the builder's posts that wait in its outbox and are not delivered: the critic's unread, read after the outbox, does not hold them. */
async function waitingUndelivered(folder) {
  const { names } = await readOutbox(folder.outbox(MemberId.parse(MEMBERS.builder)));
  const unread = await criticsUnread(folder);
  return names.map((name) => String(parseRequestFileName(name).message)).filter((id) => !unread.includes(id));
}

/** The ids of the critic's unread and of the posts on its last page, read from the views in this process, which starts no forwarder that would repair them. */
async function criticsViews(board) {
  const folder = boardFolder(board.folder);
  const unread = await criticsUnread(folder);
  const { entries } = await readLastPage(folder, CRITICS_POSTS);
  return { unread, onThePage: entries.map(({ id }) => String(id)).sort() };
}

for (const { step, where, before = async () => {} } of [
  { step: 'commit', where: 'inside its commit to the record' },
  { step: 'set-aside', where: 'as it is about to set the views aside, making the record' },
  { step: 'page-rewrite', where: 'as it is about to write a damaged page again', before: damageTheCriticsPage },
]) {
  describe(`a forwarder stopped ${where}`, () => {
    test('holds back no successor, which ends the stopped one and delivers a post made while it was stopped', async ({ signal }) => {
      const board = await newLocalBoard({ leases: { forwarder: 2000 } });
      try {
        await board.grant(GRANTS);
        await before(signal, board);
        await board.allowForwarders();
        const { marker, env } = await fixtureIn('stop-in-record.mjs', 'BOARD_STOP_IN_RECORD_MARKER');
        const starting = runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'starts the first'], { ...board.envOf(), ...env, BOARD_STOP_IN_RECORD: step });
        const first = await markedPid(signal, marker);
        await eventually(signal, () => isStopped(first), Boolean, `the first forwarder stops ${where}`);
        const answer = await postOn(board, `made while the first is stopped ${where}`);
        assert.ok(answer.status === 0 && (typeof answer.value.thread === 'string' || answer.value.queued === 'no-forwarder'), JSON.stringify(answer));
        await eventually(signal, async () => (await board.run(['facts', answer.value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', 'the post made while the first is stopped is delivered');
        assert.equal(valueOf(await starting).status, 0);
        const successor = await successorOf(signal, board, first);
        const endedWhileStopped = !(await isRunning(first));
        const written = await criticsViews(board);
        assert.ok(written.unread.includes(answer.value.id) && written.onThePage.includes(answer.value.id), 'the successor wrote the post in the views');
        signalAll([successor], 'SIGKILL');
        await eventually(signal, () => isRunning(successor), (running) => !running, 'the successor is gone, so it repairs no view');
        signalAll([first], 'SIGCONT');
        await eventually(signal, () => isRunning(first), (running) => !running, 'the first, its lease taken over, has ended');
        assert.deepEqual(await criticsViews(board), written, "the successor's views are as it wrote them");
        assert.ok(endedWhileStopped, 'the successor ended the first, which held the record');
      } finally {
        await board.close();
      }
    });
  });
}

describe('a forwarder stopped inside its commit, whose direct successor ended before it looked at the record', () => {
  test('is ended by the next forwarder, which delivers a post made while it is stopped', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 2000 } });
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { marker, env } = await fixtureIn('stop-in-record.mjs', 'BOARD_STOP_IN_RECORD_MARKER');
      const starting = runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'starts the first'], { ...board.envOf(), ...env, BOARD_STOP_IN_RECORD: 'commit' });
      const first = await markedPid(signal, marker);
      await eventually(signal, () => isStopped(first), Boolean, 'the first forwarder stops inside its commit');
      const folder = boardFolder(board.folder);
      const endsBeforeItLooks = { holder: 'ends-before-it-looks', length: 1 };
      await eventually(signal, () => takeForwarderLease(folder, endsBeforeItLooks, { clock: systemTiming.clock }).then(() => true, () => false), Boolean, "a forwarder claims the stopped one's lapsed lease and ends at once, its own lapsing");
      const answer = await postOn(board, 'made while the first is stopped and its successor has ended');
      assert.ok(answer.status === 0 && (typeof answer.value.thread === 'string' || answer.value.queued === 'no-forwarder'), JSON.stringify(answer));
      await eventually(signal, async () => (await board.run(['facts', answer.value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', 'the post made while the first is stopped is delivered');
      assert.equal(await isRunning(first), false, 'the stopped forwarder was ended');
      assert.equal(valueOf(await starting).status, 0);
    } finally {
      await board.close();
    }
  });
});

describe("a forwarder that finds the record held by a process its lapsed lease does not name", () => {
  test('leaves that process running and waits for it to let the record go', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 2000 } });
    let outsider;
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      await postDelivered(signal, board, 'makes the record');
      await board.killForwarders();
      const folder = boardFolder(board.folder);
      const holding = 'const { DatabaseSync } = require("node:sqlite"); const record = new DatabaseSync(process.argv[1]); record.exec("BEGIN IMMEDIATE"); console.log("held"); setInterval(() => {}, 60000);';
      outsider = await startWatched(process.execPath, ['-e', holding, folder.record], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
      await once(outsider.child.stdout, 'data');
      await board.allowForwarders();
      const namesTheOutsiderAsAnotherProcess = { holder: 'names-the-outsider', length: 1, pid: String(outsider.pid), identity: { host: hostname(), startedAt: 'a start that is not its own' } };
      await eventually(signal, () => takeForwarderLease(folder, namesTheOutsiderAsAnotherProcess, { clock: systemTiming.clock }).then(() => true, () => false), Boolean, 'a lease naming the outsider by its id and another start lands once the killed forwarder\'s lapses');
      const posting = postOn(board, 'waits for the outsider to let the record go');
      const untils = new Set();
      await eventually(signal, async () => {
        const lease = await readForwarderLease(folder);
        if (lease?.holder !== 'names-the-outsider') untils.add(lease?.until);
        return untils.size;
      }, (size) => size >= 3, 'a successor claims the lapsed lease and renews it while it waits for the record');
      const waiting = await eventually(signal, () => waitingUndelivered(folder), (ids) => ids.length > 0, 'the post waits in the outbox undelivered, while the process holds the record');
      assert.ok(await isRunning(outsider.pid), 'the process holding the record is not ended');
      outsider.kill('SIGKILL');
      const answer = await posting;
      assert.ok(answer.status === 0 && (typeof answer.value.thread === 'string' || answer.value.queued === 'no-forwarder'), JSON.stringify(answer));
      assert.ok(waiting.includes(answer.value.id), 'the post waited undelivered while the process held the record');
      await eventually(signal, async () => (await board.run(['facts', answer.value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', 'the post is delivered once the process has let the record go');
    } finally {
      await outsider?.stop();
      await board.close();
    }
  });
});

describe('a forwarder a command started that has not claimed the board within one forwarder lease', () => {
  let board;
  let held;
  beforeEach(async () => {
    board = await newLocalBoard({ leases: { forwarder: 1000 } });
    await board.grant(GRANTS);
    held = await heldForwarderEnv(await newScratch());
  });
  afterEach(async () => {
    try {
      await held.close();
    } finally {
      await board.close();
    }
  });
  const heldEnv = () => ({ ...board.envOf(), ...held.env });

  test('claims once it runs and delivers the post that started it, which was answered queued', async ({ signal }) => {
    const answer = valueOf(await runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'its forwarder is slow to claim'], heldEnv()));
    assert.deepEqual([answer.status, answer.value.queued], [0, 'no-forwarder'], JSON.stringify(answer));
    const late = await eventually(signal, held.pid, Boolean, 'the first forwarder is held');
    await eventually(signal, () => boardProcesses(board.folder), (pids) => pids.length === 1 && pids[0] === late, "the held forwarder is the one left in the board folder: any other the post's wait started could not claim the board's forwarders folder, and ended");
    await board.allowForwarders();
    await held.letGo(signal);
    await eventually(signal, () => leasedPids(board), (pids) => pids.includes(late), 'the forwarder that was slow to claim holds the lease');
    assert.equal((await board.run(['listen', '--as', MEMBERS.critic])).value.id, answer.value.id);
  });

  const waits = {
    'a listen': (env) => runBoard(['listen', '--as', MEMBERS.critic], env).then((done) => valueOf(done).value.id),
    "a receiver's wait": (env) => runCommand('board-receive', ['--as', MEMBERS.critic, '--harness', 'agy', '--session', 'a-session'], env).then(({ stdout }) => stdout.match(/^Message (\S+) /)?.[1]),
  };
  for (const [wait, waitedFor] of Object.entries(waits)) {
    test(`${wait} opened while no forwarder runs has one started while it waits, once the one its opening started is stopped without having claimed the board`, async ({ signal }) => {
      const queued = await postOn(board, 'queued before any forwarder may run');
      assert.equal(queued.value.queued, 'no-forwarder');
      await eventually(signal, () => boardProcesses(board.folder), (pids) => pids.length === 0, "the forwarder the queued post started has ended, refused the board's forwarders folder, so none claims it once forwarders may run");
      await board.allowForwarders();
      const waiting = waitedFor(heldEnv());
      const opening = await eventually(signal, held.pid, Boolean, 'the forwarder the opening started is held');
      process.kill(opening, 'SIGSTOP');
      assert.equal(await waiting, queued.value.id);
      assert.ok(await isStopped(opening), 'the forwarder the opening started is still stopped');
    });
  }
});

describe('a wait with a timeout that asks for a forwarder', () => {
  test('ends at its timeout, while the forwarder its ask started is still being waited for by its starter', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 8000 } });
    const held = await heldForwarderEnv(await newScratch());
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const folder = boardFolder(board.folder);
      const anothers = await takeForwarderLease(folder, { holder: 'another', length: 60_000, pid: '1' }, { clock: systemTiming.clock });
      const port = openLocalBoard(board.folder, timingOf({ forwarder: 8000 }, systemTiming.clock), { running: commandPath('board'), env: { ...board.envOf(), ...held.env } });
      await port.present(MemberId.parse(MEMBERS.critic));
      await anothers.release();
      assert.equal(await port.take(MemberId.parse(MEMBERS.critic), { timeout: 3000 }), undefined);
      const startsUnanswered = await unansweredStarts(board);
      assert.deepEqual([typeof (await held.pid()), startsUnanswered.length], ['number', 1], "the wait ended while its ask's start, of the held forwarder, was still unanswered");
    } finally {
      await heldStartEnded(signal, held, board);
      await board.close();
    }
  });
});

/** Each command with a time limit, run for 2 s, and what it prints once that has passed with no message. */
const TIMED_COMMANDS = {
  'a listen': { command: 'board', args: ['listen', '--as', MEMBERS.critic, '--timeout', '2000'], endedQuietly: (answer) => answer.none === true },
  'a receiver': { command: 'board-receive', args: ['--as', MEMBERS.critic, '--harness', 'agy', '--session', 'a-session', '--timeout', '2000'], endedQuietly: (answer) => answer.ended === 'timeout' },
  'a receiver whose event asks it to mark a message read': {
    command: 'board-receive',
    args: ['--as', MEMBERS.critic, '--harness', 'claude', '--timeout', '2000'],
    input: async (board) => harnessEvent('claude', 'UserPromptSubmit', { prompt: frameShown(await publishedPost(board, 'shown to the session'), { from: MEMBERS.builder, text: 'shown to the session', verifiedBy: 'grants-alone' }) }),
    endedQuietly: (answer) => answer.ended === 'timeout',
  },
};

/** A post the board's views show, made through a forwarder that then stops, so the board has none running. */
async function publishedPost(board, text) {
  await board.start();
  const { value } = await postOn(board, text);
  await board.stop();
  await board.allowForwarders();
  return value;
}

describe("a board given its command's deadline", () => {
  test("ends a wait by the deadline, though the wait's own timeout comes later, while the forwarder its opening started is still being waited for", async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 8000 } });
    const held = await heldForwarderEnv(await newScratch());
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { clock } = systemTiming;
      const port = openLocalBoard(board.folder, timingOf({ forwarder: 8000 }, clock, { deadline: clock.now() + 2000 }), { running: commandPath('board'), env: { ...board.envOf(), ...held.env } });
      assert.equal(await port.take(MemberId.parse(MEMBERS.critic), { timeout: 30_000 }), undefined);
      const startsUnanswered = await unansweredStarts(board);
      assert.deepEqual([typeof (await held.pid()), startsUnanswered.length], ['number', 1], "the wait ended while its opening's start, of the held forwarder, was still unanswered");
    } finally {
      await heldStartEnded(signal, held, board);
      await board.close();
    }
  });
});

describe('a receiver with a time limit whose event asks it to mark a message read', () => {
  test('ends by its time limit without arming, while the forwarder has not decided the read, and the forwarder decides it later', async ({ signal }) => {
    const board = await newLocalBoard();
    let letGo;
    try {
      await board.grant(GRANTS);
      await board.start();
      const { value: posted } = await postOn(board, 'shown to the session');
      await boardFiles(board.folder, signal).published();
      letGo = await board.holdDelivery();
      const prompt = frameShown(posted, { from: MEMBERS.builder, text: 'shown to the session', verifiedBy: 'grants-alone' });
      const { status, stdout } = await runCommand('board-receive', ['--as', MEMBERS.critic, '--harness', 'claude', '--timeout', '2000'], board.envOf(), { stdin: harnessEvent('claude', 'UserPromptSubmit', { prompt }) });
      const ended = JSON.parse(stdout);
      assert.deepEqual([status, ended.ended, ended.queued, ended.handedOver], [0, 'timeout', [posted.id], []], stdout);
      assert.equal(await board.port().armedReceiver(MemberId.parse(MEMBERS.critic)), undefined, 'the receiver never armed, so the member has no waiter');
      await letGo();
      letGo = undefined;
      await eventually(signal, async () => (await board.run(['facts', posted.id, '--as', MEMBERS.critic])).value.read, (read) => typeof read === 'string', 'the forwarder decides the read once it may');
    } finally {
      await letGo?.();
      await board.close();
    }
  });
});

describe("a read on a board given its command's deadline", () => {
  test("ends by the deadline, answered queued, while the forwarder its own ask started is still being waited for", async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 8000 } });
    const held = await heldForwarderEnv(await newScratch());
    try {
      await board.grant(GRANTS);
      const posted = await publishedPost(board, 'to be read');
      const folder = boardFolder(board.folder);
      const { clock } = systemTiming;
      const anothers = await takeForwarderLease(folder, { holder: 'another', length: 60_000, pid: '1' }, { clock });
      const port = openLocalBoard(board.folder, timingOf({ forwarder: 8000 }, clock, { deadline: clock.now() + 3000 }), { running: commandPath('board'), env: { ...board.envOf(), ...held.env } });
      await port.present(MemberId.parse(MEMBERS.critic));
      await anothers.release();
      const read = await port.markRead(BoardId.parse(posted.id), MemberId.parse(MEMBERS.critic));
      const startsUnanswered = await unansweredStarts(board);
      assert.deepEqual([read.recorded, typeof (await held.pid()), startsUnanswered.length], [false, 'number', 1], `${JSON.stringify(read)}: the read answered while its ask's start, of the held forwarder, was still unanswered`);
    } finally {
      await heldStartEnded(signal, held, board);
      await board.close();
    }
  });
});

describe('a command with a time limit on a board whose forwarder start is held', () => {
  for (const [what, { command, args, input = async () => '', endedQuietly }] of Object.entries(TIMED_COMMANDS)) {
    test(`${what} ends by its time limit, its first operation not waiting out the start`, async () => {
      const board = await newLocalBoard({ leases: { forwarder: 8000 } });
      const held = await heldForwarderEnv(await newScratch());
      let run;
      try {
        await board.grant(GRANTS);
        await board.allowForwarders();
        const given = await input(board);
        run = await startWatched(process.execPath, [commandPath(command), ...args], { env: { ...board.envOf(), ...held.env }, stdio: ['pipe', 'pipe', 'ignore'] });
        run.child.stdin.end(given);
        const [printed] = await once(run.child.stdout, 'data');
        const answer = JSON.parse(String(printed));
        const startsUnanswered = await unansweredStarts(board);
        assert.deepEqual([endedQuietly(answer), typeof (await held.pid()), startsUnanswered.length], [true, 'number', 1], `${JSON.stringify(answer)}: it answered while its first operation's start, of the held forwarder, was still unanswered`);
      } finally {
        run?.kill('SIGKILL');
        await held.close();
        await board.close();
      }
    });
  }
});

describe('a post whose request is written as its forwarder ends idle', () => {
  test('is delivered, by that forwarder or one started again, and is not answered queued', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { idle: 1000, forwarder: 60_000 } });
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const entry = await entryHeldAtRelease(await newScratch());
      await entry.arm();
      assert.equal((await entry.run(board, ['present', MEMBERS.critic])).status, 0);
      const ending = await entry.stopping(signal);
      assert.deepEqual(await leasedPids(board), [ending], 'the forwarder ending idle still holds its live lease');
      const posting = entry.run(board, ['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'written as its forwarder ends']);
      const outbox = boardFolder(board.folder).outbox(MemberId.parse(MEMBERS.builder));
      await eventually(signal, async () => (await readOutbox(outbox).catch(() => ({ names: [] }))).names, (names) => names.length > 0, "the post's request is written");
      await entry.letGo();
      const answer = await posting;
      assert.deepEqual([answer.status, typeof answer.value?.thread, answer.value?.queued], [0, 'string', undefined], JSON.stringify(answer));
    } finally {
      await board.close();
    }
  });
});

async function firstLine(stream) {
  let text = '';
  for await (const chunk of stream) {
    text += chunk;
    if (text.includes('\n')) return text.split('\n')[0];
  }
  return text;
}

describe('where no forwarder may be had', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  test('a post answers queued with no-forwarder where the forwarders folder cannot be written, leaves no forwarder process running, and its output says why', async () => {
    const { status, value } = await postOn(board, 'nowhere to run');
    assert.deepEqual([status, value.queued], [0, 'no-forwarder']);
    assert.deepEqual(await boardProcesses(board.folder), []);
    const log = await readFile(path.join(board.folder, FORWARDER_LOG), 'utf8');
    assert.match(log, /"refused":"board-failed"/);
  });

  test('a command that only reads starts the forwarder where it may, and a post queued before is then delivered', async ({ signal }) => {
    const queued = await postOn(board, 'waits for a forwarder');
    assert.equal(queued.value.queued, 'no-forwarder');
    await board.allowForwarders();
    assert.equal((await board.run(['present', MEMBERS.critic])).status, 0);
    await theOneForwarder(signal, board);
    assert.equal((await board.run(['listen', '--as', MEMBERS.critic])).value.id, queued.value.id);
  });
});

describe('the command the board is run from', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  test('a board command run through a link to the entry starts the forwarder from the entry the link names', async ({ signal }) => {
    await board.allowForwarders();
    const linked = path.join(await newScratch(), 'board-link');
    await symlink(commandPath('board'), linked);
    const { status, stdout } = await runProcess(process.execPath, [linked, 'post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'by link'], { env: board.envOf() });
    assert.deepEqual([status, JSON.parse(stdout).queued], [0, undefined]);
    await theOneForwarder(signal, board);
  });

  test('a command whose configuration is named by a path relative to the folder it runs in starts a forwarder that forwards the same board', async ({ signal }) => {
    await board.allowForwarders();
    const { BOARD_CONFIG: config, ...env } = board.envOf();
    const ran = await runProcess(process.execPath, [commandPath('board'), 'post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'configured relatively'], { env: { ...env, BOARD_CONFIG: path.basename(config) }, cwd: path.dirname(config) });
    const { status, value } = valueOf(ran);
    assert.deepEqual([status, typeof value.thread, value.queued], [0, 'string', undefined]);
    await theOneForwarder(signal, board);
  });

  test('the first command on a board folder that does not exist yet makes it and starts the forwarder there', async ({ signal }) => {
    await rm(board.folder, { recursive: true });
    assert.deepEqual(await board.run(['present', MEMBERS.critic]), { status: 0, value: { present: false } });
    assert.equal((await stat(board.folder)).isDirectory(), true);
    await theOneForwarder(signal, board);
  });
});
