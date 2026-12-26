import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEANING_OF_ABSENCE } from '../src/records.mjs';
import { chmod, rm, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardProcesses, signalAll } from './support/places/local/started-forwarders.mjs';
import { entryHeldAtRelease } from './support/places/local/held-at-release.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { criticsUnread, firstLine, fixtureIn, lastHolder, leasedPids, markedPid, pastSinceMade, postOn, startOutputsLeft, theOneForwarder } from './support/places/local/started-forwarder-cases.mjs';
import { heldForwarderEnv } from './support/places/local/held-forwarder.mjs';
import { envOver } from './support/values/command-env.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { readOutbox } from '../src/local/outbox.mjs';
import { parseRequestFileName } from '../src/forwarder/requests.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { MemberId } from '../src/member-id.mjs';
import { FORWARDER_LOG } from '../src/local/forwarder-starter.mjs';
import { linesSaid } from './support/places/local/forwarder-output.mjs';
import { commandPath, doorPath } from './support/places/commands.mjs';
import { isRunning, isStopped, runProcess, startWatched, valueOf } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-started-');
const { DatabaseSync } = await loadSqlite();

describe('a command that finds no forwarder starts one', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.allowForwarders();
  });
  afterEach(() => board.close());

  const logLines = () => linesSaid(path.join(board.folder, FORWARDER_LOG));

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
      const one = (await postOn(idle, 'one')).value;
      assert.equal(one.queued, undefined);
      assert.deepEqual((await idle.run(['read', one.id, '--as', MEMBERS.critic])).value, { read: one.id }, 'the post has its outcome, so it holds the forwarder no longer');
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
    const standIn = await startWatched(process.execPath, ['-e', hook, path.join(doorPath('agy'), 'board-receive.mjs'), MEMBERS.critic], { env: board.envOf(), stdio: ['pipe', 'pipe', 'inherit'] });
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

/** The idle length of the boards whose forwarder is held past its idle spell, short so a case sees it pass. */
const SHORT_IDLE_MS = 1000;
/** Their bound on a message out of reach, well past the idle length, so a forwarder that counted only requests would end first. */
const LONGER_BOUND_MS = 4000;

describe('a local forwarder a command started, past its idle spell', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard({ leases: { idle: SHORT_IDLE_MS, undeliverable: LONGER_BOUND_MS } });
    await board.grant(GRANTS);
    await board.allowForwarders();
  });
  afterEach(() => board.close());

  const postToTheDeaf = async () => {
    const posted = (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'to a member nothing listens for'])).value;
    assert.equal(typeof posted.thread, 'string', JSON.stringify(posted));
    return posted;
  };
  const undeliverableOnceEnded = async (signal, forwarder, posted) => {
    await eventually(signal, () => isRunning(forwarder), (running) => !running, 'the forwarder ends');
    await board.stop();
    const facts = (await board.run(['facts', posted.id, '--as', MEMBERS.builder])).value;
    assert.equal(facts.undeliverable?.state, 'deaf', `the forwarder ended before the message had its outcome: ${JSON.stringify(facts)}`);
  };

  test('A25 a local forwarder past its idle spell with an unread message to a deaf member keeps forwarding until the undeliverable fact is written, then ends', async ({ signal }) => {
    const posted = await postToTheDeaf();
    await undeliverableOnceEnded(signal, await lastHolder(board), posted);
  });

  test('a forwarder started after another delivered a message that has no outcome yet keeps forwarding until its undeliverable fact is written, then ends', async ({ signal }) => {
    const posted = await postToTheDeaf();
    const delivering = await lastHolder(board);
    await board.stop();
    await board.allowForwarders();
    await board.run(['facts', posted.id, '--as', MEMBERS.builder]);
    const restarted = await lastHolder(board);
    assert.notEqual(restarted, delivering, 'a command started another forwarder');
    await undeliverableOnceEnded(signal, restarted, posted);
  });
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

describe("a started forwarder's output", () => {
  test("is the board's output file from its claim on: one stopped inside its first renewal, before it opens the board, has made it so, and leaves no start output", async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 60_000 } });
    let posting;
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { marker, env } = fixtureIn(await newScratch(), 'stop-in-renewal.mjs', 'BOARD_STOP_IN_RENEWAL_MARKER');
      posting = await startWatched(process.execPath, [commandPath('board'), 'post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'starts the first'], { env: envOver(board.envOf(), env), stdio: ['ignore', 'ignore', 'ignore'] });
      const first = await markedPid(signal, marker);
      await eventually(signal, () => isStopped(first), Boolean, 'the first forwarder stops inside its first renewal, having claimed the board');
      assert.deepEqual([await startOutputsLeft(board), (await stat(path.join(board.folder, FORWARDER_LOG))).isFile()], [[], true]);
    } finally {
      posting?.kill('SIGKILL');
      await board.close();
    }
  });
});

describe('a command stopped while the forwarder it started claims the board', () => {
  test("answers once it goes on, though the staleness lease passed while it was stopped, and the forwarder's output is the board's output file", async ({ signal }) => {
    const leases = { forwarder: 4000, staleWrite: 300 };
    const board = await newLocalBoard({ leases });
    const scratch = await newScratch();
    const held = await heldForwarderEnv(scratch);
    let run;
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      run = await startWatched(process.execPath, [commandPath('board'), 'present', MEMBERS.critic], { env: envOver(board.envOf(), held.env), stdio: ['ignore', 'pipe', 'pipe'] });
      await eventually(signal, held.pid, Boolean, 'the started forwarder is held');
      run.kill('SIGSTOP');
      const [startOutput] = await startOutputsLeft(board);
      await pastSinceMade(signal, path.join(board.folder, startOutput), scratch, leases.staleWrite);
      await held.letGo(signal);
      await eventually(signal, () => startOutputsLeft(board), (left) => left.length === 0, 'the forwarder has claimed the board, and its output is no longer under the name it started with');
      run.kill('SIGCONT');
      const [answer, status] = await Promise.all([firstLine(run.child.stdout), run.exited]);
      assert.deepEqual([status, JSON.parse(answer || '{}')], [[0, null], { present: false, means: MEANING_OF_ABSENCE }], answer);
      const said = await eventually(signal, () => linesSaid(path.join(board.folder, FORWARDER_LOG)), (lines) => lines.length > 0, "the forwarder's first line in the board's output file");
      assert.deepEqual(said[0], { forwarding: board.folder });
    } finally {
      run?.kill('SIGKILL');
      await held.close();
      await board.close();
    }
  });
});

describe('where no forwarder may be had', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  test('a post answers queued with no-forwarder where each forwarder its command starts ends before any of its own code runs, its request left on the board, and that forwarder\'s output left in the board folder', async () => {
    const { status, value } = await postOn(board, 'nowhere to run');
    assert.deepEqual([status, value.queued, value.why], [0, 'no-forwarder', undefined], JSON.stringify(value));
    assert.deepEqual(await requestsWaiting(board), [value.id]);
    assert.ok((await startOutputsLeft(board)).length > 0, 'the output of a forwarder that ended before its own code ran is left in the board folder');
  });

  test('a command that only reads starts the forwarder where it may, which removes the outputs earlier starts left, and a post queued before is then delivered', async ({ signal }) => {
    const queued = await postOn(board, 'waits for a forwarder');
    assert.equal(queued.value.queued, 'no-forwarder');
    const leftBefore = await startOutputsLeft(board);
    assert.ok(leftBefore.length > 0, 'the starts before left their outputs');
    await board.allowForwarders();
    assert.equal((await board.run(['present', MEMBERS.critic])).status, 0);
    await theOneForwarder(signal, board);
    assert.equal((await board.run(['listen', '--as', MEMBERS.critic])).value.id, queued.value.id);
    assert.deepEqual((await startOutputsLeft(board)).filter((name) => leftBefore.includes(name)), [], 'the forwarder that claimed removed the outputs earlier starts left');
  });
});

/** The ids of the posts whose requests wait in the builder's outbox. */
const requestsWaiting = async (board) => (await readOutbox(boardFolder(board.folder).outbox(MemberId.parse(MEMBERS.builder)))).names.map((name) => String(parseRequestFileName(name).message));

/** The start of what a post is told where the board's forwarder ended failing, before the reason. */
const FAILED = "the board's forwarder ended, failing: ";
/** What a post is told after the reason, where the board's forwarder ended failing. */
const LEFT_ON_THE_BOARD = '. A request waits on the board for a forwarder that can serve it';

/** The forwarder lease of the boards whose forwarder cannot serve them: long enough that a second post begins within it, even on a loaded machine. */
const REFUSED_BOARD_LEASE = 10000;

describe('a command whose forwarder cannot serve the board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard({ leases: { forwarder: REFUSED_BOARD_LEASE } });
    await board.grant(GRANTS);
    await board.allowForwarders();
  });
  afterEach(() => board.close());

  test("a post where the forwarders folder cannot be written answers queued with the refusal its forwarder printed, says its request is left on the board, which it is, and leaves no forwarder running", async () => {
    const { forwarders } = boardFolder(board.folder);
    await chmod(forwarders, 0o555);
    try {
      const { status, value } = await postOn(board, 'its forwarder is refused the board');
      assert.deepEqual([status, value.queued], [0, 'unreachable'], JSON.stringify(value));
      assert.ok(value.why.startsWith(`${FAILED}the forwarder was refused board-failed: EACCES`) && value.why.includes(LEFT_ON_THE_BOARD), value.why);
      assert.deepEqual(await requestsWaiting(board), [value.id]);
      assert.deepEqual(await boardProcesses(board.folder), []);
    } finally {
      await chmod(forwarders, 0o755);
    }
  });

  test("posts in separate commands where the forwarders folder cannot be written are each told the refusal, the second starting no forwarder, and a later post starts one again", async ({ signal }) => {
    const { forwarders } = boardFolder(board.folder);
    const output = path.join(board.folder, FORWARDER_LOG);
    const toldTheRefusal = ({ status, value }) => status === 0 && value.queued === 'unreachable' && value.why.startsWith(`${FAILED}the forwarder was refused board-failed: EACCES`);
    await chmod(forwarders, 0o555);
    try {
      const first = await postOn(board, 'the first post');
      const refusedOutput = await stat(output);
      const second = await postOn(board, 'the second post');
      assert.deepEqual([first, second].map(toldTheRefusal), [true, true], JSON.stringify([first.value, second.value]));
      assert.equal((await stat(output)).ino, refusedOutput.ino, 'the second post started no forwarder');
      const postedAgain = async () => ({ answer: await postOn(board, 'a post once a forwarder lease has passed'), output: await stat(output) });
      const again = await eventually(signal, postedAgain, ({ output: kept }) => kept.ino !== refusedOutput.ino, 'a later post starts a forwarder again');
      assert.ok(toldTheRefusal(again.answer), JSON.stringify(again.answer.value));
    } finally {
      await chmod(forwarders, 0o755);
    }
  });

  test('a post on a board folder named this build\'s form, holding a record an earlier build made, answers queued with what the record answered its forwarder, its request left on the board', async () => {
    const record = new DatabaseSync(boardFolder(board.folder).record);
    record.exec('CREATE TABLE posts (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, sender TEXT NOT NULL, recipient TEXT NOT NULL, record TEXT NOT NULL)');
    record.close();
    const { status, value } = await postOn(board, 'its forwarder meets an earlier record');
    assert.deepEqual([status, value.queued], [0, 'unreachable'], JSON.stringify(value));
    assert.ok(value.why.startsWith(`${FAILED}the board's record answered "SQL logic error"${LEFT_ON_THE_BOARD}`), value.why);
    assert.deepEqual(await requestsWaiting(board), [value.id]);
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

  test('a command whose configuration and state folder are named by paths relative to the folder it runs in starts a forwarder that forwards the same board', async ({ signal }) => {
    await board.allowForwarders();
    const { BOARD_CONFIG: config, BOARD_STATE: state, ...env } = board.envOf();
    const ran = await runProcess(process.execPath, [commandPath('board'), 'post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'configured relatively'], { env: { ...env, BOARD_CONFIG: path.basename(config), BOARD_STATE: path.relative(path.dirname(config), state) }, cwd: path.dirname(config) });
    const { status, value } = valueOf(ran);
    assert.deepEqual([status, typeof value.thread, value.queued], [0, 'string', undefined]);
    await theOneForwarder(signal, board);
  });

  test('the first command on a board folder that does not exist yet makes it and starts the forwarder there', async ({ signal }) => {
    await board.allowForwarders();
    await rm(board.folder, { recursive: true });
    assert.deepEqual(await board.run(['present', MEMBERS.critic]), { status: 0, value: { present: false, means: MEANING_OF_ABSENCE } });
    assert.equal((await stat(board.folder)).isDirectory(), true);
    await theOneForwarder(signal, board);
  });
});
