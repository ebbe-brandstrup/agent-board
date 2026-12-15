import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import { once } from 'node:events';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemTiming } from './support/values/clock.mjs';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardProcesses, signalAll } from './support/places/local/started-forwarders.mjs';
import { entryHeldAtRelease } from './support/places/local/held-at-release.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { heldForwarderEnv } from './support/places/local/held-forwarder.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { readOutbox } from '../src/local/outbox.mjs';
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

/** Waits until the board folder has exactly one process running in it, and that process holds the board's live lease; resolves to its pid. */
async function theOneForwarder(signal, board) {
  const running = await theOneProcess(signal, board);
  assert.deepEqual(await leasedPids(board), [running], 'the one forwarder process holds the live lease');
  return running;
}

const postOn = (board, text) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text]);

/** A fixture loaded into a board's commands, by `--import`, and the file it names the process it acts on in. */
const fixtureIn = async (name, variable) => {
  const marker = path.join(await newScratch(), 'marker');
  return { marker, env: { NODE_OPTIONS: `--import=${new URL(`./support/places/local/${name}`, import.meta.url).href}`, [variable]: marker } };
};
/** The process id a fixture wrote in its marker, once one has. */
const markedPid = (signal, marker) => eventually(signal, () => readFile(marker, 'utf8').catch(() => ''), (text) => text !== '', 'a forwarder takes the fixture\'s marker').then(Number);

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
    assert.deepEqual(answers.map(({ value }) => value.queued), Array(8).fill(undefined));
    assert.equal((await liveForwarderRecords(boardFolder(board.folder).forwarders)).length, 1);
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
      const started = await theOneProcess(signal, idle);
      await eventually(signal, () => isRunning(started), (running) => !running, 'the forwarder ends once the board has been idle for its idle lease');
      assert.deepEqual(await liveForwarderRecords(boardFolder(idle.folder).forwarders), []);
      assert.equal((await postOn(idle, 'two')).value.queued, undefined);
      assert.notEqual(await theOneProcess(signal, idle), started);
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
      assert.ok(isRunning(group), 'the receiver the hook started still runs');
      process.kill(-group, 'SIGKILL');
      await eventually(signal, () => isRunning(group), (running) => !running, 'the hook is gone');
      assert.ok(isRunning(forwarder), 'the forwarder runs on');
    } finally {
      if (Number.isInteger(group)) signalAll([-group], 'SIGKILL');
      await standIn.stop();
    }
  });
});

describe('a post whose forwarder stops making progress after its request is written', () => {
  test('is delivered by a forwarder its own wait starts once the stopped one lapses, and is not answered queued', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 2000 } });
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      assert.equal((await postOn(board, 'starts the first')).value.queued, undefined);
      const first = await theOneForwarder(signal, board);
      await board.pauseForwarders();
      const answer = await postOn(board, 'made while the first is stopped and its lease still live');
      assert.deepEqual([answer.status, typeof answer.value?.thread, answer.value?.queued], [0, 'string', undefined], JSON.stringify(answer));
      const [successor] = await leasedPids(board);
      assert.notEqual(successor, first, 'a successor holds the lease');
      assert.ok(isRunning(first), 'the first is stopped, not ended');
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
      assert.equal(answer.status, 0, JSON.stringify(answer));
      await eventually(signal, async () => (await board.run(['facts', answer.value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', 'the post made while the first is stopped is delivered');
      const [successor] = await leasedPids(board);
      assert.notEqual(successor, first, 'a successor holds the lease');
      assert.ok(await isStopped(first), 'the first is still stopped');
    } finally {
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
  test('ends at its timeout, while the forwarder its ask started is still being waited for by its starter', async () => {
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
      const startsUnanswered = (await readdir(board.folder)).filter((name) => name.startsWith(`.${FORWARDER_LOG}.`));
      assert.deepEqual([typeof (await held.pid()), startsUnanswered.length], ['number', 1], "the wait ended while its ask's start, of the held forwarder, was still unanswered");
    } finally {
      await held.close();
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
  test("ends a wait by the deadline, though the wait's own timeout comes later, while the forwarder its opening started is still being waited for", async () => {
    const board = await newLocalBoard({ leases: { forwarder: 8000 } });
    const held = await heldForwarderEnv(await newScratch());
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { clock } = systemTiming;
      const port = openLocalBoard(board.folder, timingOf({ forwarder: 8000 }, clock, { deadline: clock.now() + 2000 }), { running: commandPath('board'), env: { ...board.envOf(), ...held.env } });
      assert.equal(await port.take(MemberId.parse(MEMBERS.critic), { timeout: 30_000 }), undefined);
      const startsUnanswered = (await readdir(board.folder)).filter((name) => name.startsWith(`.${FORWARDER_LOG}.`));
      assert.deepEqual([typeof (await held.pid()), startsUnanswered.length], ['number', 1], "the wait ended while its opening's start, of the held forwarder, was still unanswered");
    } finally {
      await held.close();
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
      assert.equal(await board.port().memberRecord(MemberId.parse(MEMBERS.critic)), undefined, 'the receiver never armed, so the member has no record');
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
  test("ends by the deadline, answered queued, while the forwarder its own ask started is still being waited for", async () => {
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
      const startsUnanswered = (await readdir(board.folder)).filter((name) => name.startsWith(`.${FORWARDER_LOG}.`));
      assert.deepEqual([read.recorded, typeof (await held.pid()), startsUnanswered.length], [false, 'number', 1], `${JSON.stringify(read)}: the read answered while its ask's start, of the held forwarder, was still unanswered`);
    } finally {
      await held.close();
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
        const startsUnanswered = (await readdir(board.folder)).filter((name) => name.startsWith(`.${FORWARDER_LOG}.`));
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
