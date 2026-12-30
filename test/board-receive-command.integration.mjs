import { describe, test, beforeEach, afterEach, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { attachedReceiverIn, parseAttachedReceiver } from '../src/agy/attached-receiver.mjs';
import { commandPath } from './support/places/commands.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';
import { allInTurn, isRunning, isStopped, killIfStill, runCommand, startWatched, stopAll, textOf } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { newTerminal, terminalHere } from './support/places/real-harness/terminal.mjs';
import { frameShown } from './support/values/frames.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { processIdentity } from '../src/harness-process.mjs';
import { makeOwnFolder, ownFoldersOf } from '../src/local/board-folders.mjs';
import { MemberId } from '../src/member-id.mjs';
import { memberRecordOf } from './support/places/local/decided-records.mjs';
import { envOver } from './support/values/command-env.mjs';

/*
 * The door file of `board-receive`, the receiver a harness runs. Its cases run on the local board:
 * they prove the command's translation of each event and each way a receiver ends, which is the
 * same on every board, while what differs between boards, the port's storage and order, is the
 * board port suite's. The one exception is a receiver's retirement by a newer one, which also runs
 * on the NATS board, as a race between two receivers' processes arming on each board's store.
 */

const { builder, critic } = MEMBERS;
const RECEIVE = commandPath('board-receive');
const scratch = scratchFolders('board-receive-command-');
const natsServer = natsServerPerFile();

/** Each board a receiver's retirement runs on, and what it verifies a sender whose entry names no user by. */
const BOARDS = {
  local: { open: () => newLocalBoard(), verifiedBy: newLocalBoard.verifiesSenders.withoutUser },
  NATS: { open: async () => newNatsBoard({ account: await natsServer.account() }), verifiedBy: newNatsBoard.verifiesSenders.withoutUser },
};

/** A message as a session is shown it on the local board, its sender's entry naming no user. */
const frameOf = (posted, text) => frameShown(posted, { from: builder, text, verifiedBy: 'grants-alone' });

/** Environment with agy's conversation metadata carrying `session`. */
const agyEnv = (env, session) => ({ ...env, ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: session }) });

/** Starts an agy-row receiver of `member`, the critic unless given, on `session`, which runs until it ends or the case does; `stdout` resolves to what it printed. */
async function agyReceiver(env, session, member = critic) {
  const receiver = await startWatched(process.execPath, [RECEIVE, '--as', member, '--harness', 'agy'], { env: agyEnv(env, session), stdio: ['ignore', 'pipe', 'ignore'] });
  return { ...receiver, stdout: textOf(receiver.child.stdout) };
}

/**
 * A process standing for a harness session: it runs `command` through `sh -c` as its child, as a
 * harness runs a hook, with the child's standard input a pipe the session holds and never writes, and
 * runs until it is killed. It prints the child's process id.
 */
const SESSION = "const child = require('node:child_process').spawn('/bin/sh', ['-c', process.argv[1]], { stdio: ['pipe', 'ignore', 'ignore'] }); process.stdout.write(String(child.pid)); setInterval(() => {}, 60000);";

/** The variables a board's environment sets over this process's own, which reach the board. */
const setByTheBoard = (env) => Object.fromEntries(Object.entries(env).filter(([name, value]) => process.env[name] !== value));

const quoted = (part) => `'${part.replaceAll("'", "'\\''")}'`;

/** Loaded into a receiver's process, it stops the process once its first write of its member's record lands (`pause-in-record-write.mjs`). */
const PAUSED_IN_RECORD_WRITE = `--import=${new URL('./support/places/harness/pause-in-record-write.mjs', import.meta.url).href}`;
/** Loaded into a receiver's process, it stops the process once it has handled its first SIGHUP (`stop-after-first-hangup.mjs`). */
const STOPPED_AFTER_FIRST_HANGUP = `--import=${new URL('./support/places/harness/stop-after-first-hangup.mjs', import.meta.url).href}`;
/** Loaded into a receiver's process, it stops the process inside its first commit of its member's wake record (`pause-in-wake-commit.mjs`). */
const PAUSED_IN_WAKE_COMMIT = `--import=${new URL('./support/places/harness/pause-in-wake-commit.mjs', import.meta.url).href}`;

describe('board-receive on a local board', () => {
  let board;
  const started = [];
  const receivers = [];
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => allInTurn([() => stopAll(started.splice(0)), ...receivers.splice(0).map((receiver) => () => killIfStill(receiver)), () => board.close()]));

  const env = () => board.envOf(critic);
  const post = async (text) => (await board.run(['post', '--from', builder, '--to', critic, text])).value;
  const isPresent = () => board.present(critic);
  const receive = (args, stdin = '', overrideEnv = env()) => runCommand('board-receive', ['--as', critic, ...args], overrideEnv, { stdin });
  const waitingReceiver = async (receiverSession) => {
    const receiver = await agyReceiver(env(), receiverSession);
    started.push(receiver);
    return receiver;
  };
  /**
   * Starts a session process whose child runs `command`, in `sessionEnv` or the board's environment,
   * and resolves to the session. The child is
   * recorded with its start, so the case's cleanup kills it only while its id is still its own.
   */
  const session = async (command, sessionEnv = env()) => {
    const sessionProcess = await startWatched(process.execPath, ['-e', SESSION, command], { env: sessionEnv, stdio: ['ignore', 'pipe', 'ignore'] });
    started.push(sessionProcess);
    const pid = Number(String((await once(sessionProcess.child.stdout, 'data'))[0]));
    receivers.push({ pid, startedAt: (await processIdentity(pid))?.startedAt });
    return sessionProcess;
  };
  const criticsRecord = () => memberRecordOf(board.folder, MemberId.parse(critic));
  /** The command line that runs an agy-row receiver, its outcome written to `out`. */
  const agyReceiverInto = (out) => `exec ${[process.execPath, RECEIVE, '--as', critic, '--harness', 'agy'].map(quoted).join(' ')} > ${quoted(out)}`;

  test("A4 fed Claude Code's UserPromptSubmit, a receiver hands over the message waiting with exit 2, printing nothing on standard output", async () => {
    const waiting = await post('one');
    const { status, stdout, stderr } = await receive(['--harness', 'claude'], harnessEvent('claude', 'UserPromptSubmit', { prompt: 'hello' }));
    assert.deepEqual([status, stdout, stderr], [2, '', frameOf(waiting, 'one')]);
  });

  test("A5 a receiver run in a terminal whose owner is killed outright ends by itself, its member's end recorded, though its outputs went with the terminal", { skip: terminalHere().leftOut }, async ({ signal }) => {
    const folder = await scratch();
    const terminal = newTerminal(folder);
    started.push({ stop: () => terminal.close() });
    const environment = { PATH: process.env.PATH, HOME: process.env.HOME, ...setByTheBoard(env()), ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'in-a-terminal' }) };
    const window = await terminal.open('receiver', { program: process.execPath, args: [RECEIVE, '--as', critic, '--harness', 'agy'], environment }, folder);
    receivers.push({ pid: window.pid, startedAt: (await processIdentity(window.pid))?.startedAt });
    await eventually(signal, isPresent, (present) => present, 'the receiver makes its member present');
    terminal.killServer();
    await eventually(signal, () => isRunning(window.pid), (running) => !running, 'the receiver ends once its terminal is gone');
    assert.equal(typeof (await criticsRecord()).ended, 'string');
  });

  test('A5 a receiver signalled again after it has handled its first SIGHUP still ends by itself with its harness ended recorded', async ({ signal }) => {
    const out = path.join(await scratch(), 'outcome.json');
    const dying = await session(agyReceiverInto(out), agyEnv(envOver(env(), { NODE_OPTIONS: STOPPED_AFTER_FIRST_HANGUP }), 'signalled-twice'));
    await eventually(signal, isPresent, (present) => present, 'the receiver makes its member present');
    const { pid: receiver } = receivers.at(-1);
    process.kill(receiver, 'SIGHUP');
    await eventually(signal, () => isStopped(receiver), Boolean, 'the receiver stops itself once it has handled its first SIGHUP');
    process.kill(receiver, 'SIGHUP');
    dying.kill('SIGKILL');
    await settles(signal, dying.exited, 'the harness is gone before the receiver looks for it');
    process.kill(receiver, 'SIGCONT');
    await eventually(signal, () => isRunning(receiver), (running) => !running, 'the receiver ends');
    assert.equal(typeof (await criticsRecord()).ended, 'string');
  });

  test('A15 a receiver stopped by a signal, here SIGHUP, ends as stopped, and its member is not present once it has ended', async ({ signal }) => {
    const receiver = await waitingReceiver('stopped-by-a-signal');
    await eventually(signal, isPresent, (present) => present, 'the receiver makes its member present');
    receiver.kill('SIGHUP');
    await settles(signal, receiver.exited, 'the receiver ends on SIGHUP');
    assert.deepEqual([JSON.parse(await receiver.stdout).ended, await isPresent()], ['stopped', false]);
  });

  test('ATTACH5 an agy receiver with ANTIGRAVITY_APP_DATA_DIR and an existing conversation folder writes its armed receiver id to agent-board-attached-receiver.json', async ({ signal }) => {
    const dataFolder = await scratch();
    const conv = 'attached-boundary';
    await mkdir(path.join(dataFolder, 'brain', conv), { recursive: true });
    const receiver = await agyReceiver({ ...env(), ANTIGRAVITY_APP_DATA_DIR: dataFolder }, conv);
    started.push(receiver);
    const file = attachedReceiverIn(dataFolder, conv);
    const recordedId = await eventually(signal, () => readFile(file, 'utf8').then(parseAttachedReceiver, () => undefined), (id) => id !== undefined, 'receiver writes its attached id');
    assert.equal(recordedId, (await criticsRecord()).waiter);
    receiver.kill('SIGHUP');
    await settles(signal, receiver.exited, 'the receiver ends on SIGHUP');
  });

  for (const [which, recordedBefore] of [['the first version of the record', async () => {}], ['a later version of the record', () => board.run(['heartbeat', '--as', critic])]]) {
    test(`a receiver stopped as ${which} lands holds back no newer receiver of its session: the newer one arms and hands the next message over while it stays stopped`, async ({ signal }) => {
      await recordedBefore();
      const stopped = await agyReceiver(envOver(env(), { NODE_OPTIONS: PAUSED_IN_RECORD_WRITE }), 'the-session');
      started.push(stopped);
      try {
        await eventually(signal, () => isStopped(stopped.pid), Boolean, 'the first receiver stops once its arming lands in the record');
        assert.equal((await criticsRecord())?.session, 'the-session', "the first receiver stopped once its arming had landed in the member's record");
        const newer = await waitingReceiver('the-session');
        const posted = await post('while the first receiver is stopped');
        const [status] = await settles(signal, newer.exited, 'the newer receiver ends once it has handed the message over');
        assert.deepEqual([status, (await newer.stdout).startsWith(`Message ${posted.id} `)], [0, true]);
        assert.ok(await isStopped(stopped.pid), 'the first receiver was still stopped when the newer one handed the message over');
        stopped.kill('SIGCONT');
        await settles(signal, stopped.exited, 'the first receiver ends once it is resumed');
        const retired = JSON.parse(await stopped.stdout);
        assert.deepEqual([retired.ended, retired.handedOver], ['newer-receiver', []]);
      } finally {
        stopped.kill('SIGCONT');
      }
    });
  }

  test("a receiver paused inside its wake commit does not hold a newer receiver's wake", async ({ signal }) => {
    const posted = await post('waiting before either receiver');
    const paused = await agyReceiver(envOver(env(), { NODE_OPTIONS: PAUSED_IN_WAKE_COMMIT }), 'the-session');
    started.push(paused);
    try {
      await eventually(signal, () => isStopped(paused.pid), Boolean, 'the first receiver stops inside its wake commit');
      const newer = await waitingReceiver('the-session');
      const [status] = await settles(signal, newer.exited, "the newer receiver ends once it has committed its wake and handed the message over");
      assert.deepEqual([status, (await newer.stdout).startsWith(`Message ${posted.id} `)], [0, true]);
      assert.ok(await isStopped(paused.pid), 'the first receiver was still stopped when the newer one handed the message over');
      paused.kill('SIGCONT');
      await settles(signal, paused.exited, 'the first receiver ends once it is resumed');
    } finally {
      paused.kill('SIGCONT');
    }
  });

  test("receivers started before a forwarder failed on the record, and while it had, and a listen started while it had, wait through it, and each gives the post made once the record is put back", async ({ signal }) => {
    const { record } = boardFolder(board.folder);
    const before = await waitingReceiver('before-the-failure');
    await eventually(signal, isPresent, (present) => present, 'the receiver started before the failure makes its member present');
    await board.stop();
    const putBack = path.join(await scratch(), 'record.sqlite');
    await copyFile(record, putBack);
    await writeFile(record, 'not the record'.repeat(64));
    await board.allowForwarders();
    const { value: queued } = await board.run(['post', '--from', builder, '--to', critic, 'while it fails']);
    assert.deepEqual([queued.queued, /the board's forwarder ended/.test(queued.why)], ['unreachable', true], JSON.stringify(queued));
    const during = await agyReceiver(env(), 'during-the-failure', MEMBERS.orchestrator);
    started.push(during);
    await eventually(signal, () => board.present(MEMBERS.orchestrator), (present) => present, 'the receiver started during the failure makes its member present');
    const listening = runCommand('board', ['listen', '--as', builder], env());
    await copyFile(putBack, record);
    const forBuilder = (await board.run(['post', '--from', critic, '--to', builder, 'for the listen'])).value;
    const forOrchestrator = (await board.run(['post', '--from', critic, '--to', MEMBERS.orchestrator, 'once it is put back'])).value;
    const [[beforeStatus], [duringStatus]] = await Promise.all([settles(signal, before.exited, 'the receiver started before hands over'), settles(signal, during.exited, 'the receiver started during hands over')]);
    assert.deepEqual([beforeStatus, (await before.stdout).startsWith('Message '), (await before.stdout).includes('while it fails')], [0, true, true]);
    const listened = await settles(signal, listening, 'the listen gives the post');
    assert.deepEqual([listened.status, JSON.parse(listened.stdout).id, JSON.parse(listened.stdout).text], [0, forBuilder.id, 'for the listen']);
    assert.deepEqual([duringStatus, (await during.stdout).startsWith(`Message ${forOrchestrator.id} `), (await during.stdout).includes('once it is put back')], [0, true, true]);
  });

  test('a receiver whose wake record the local board cannot open refuses as board-failed with exit 1, handing nothing over, and leaves the message for a receiver that can open it', async () => {
    const posted = await post('unrecorded');
    const own = await ownFoldersOf(boardFolder(board.folder), MemberId.parse(critic));
    await makeOwnFolder(own, own.state);
    await writeFile(own.wakes, 'a file where the record keeps its versions');
    const failed = await receive(['--harness', 'agy'], '', agyEnv(env(), 'a-session'));
    assert.deepEqual([failed.status, failed.stdout, failed.stderr.startsWith('board-receive: board-failed: ')], [1, '', true]);
    await rm(own.wakes);
    const next = await receive(['--harness', 'agy'], '', agyEnv(env(), 'a-session'));
    assert.deepEqual([next.status, next.stdout.startsWith(`Message ${posted.id} `)], [0, true]);
  });
});

for (const [kind, { open, verifiedBy }] of Object.entries(BOARDS)) {
  describe(`A5 one receiver per session, the newest, on the ${kind} board`, () => {
    let board;
    const started = [];
    beforeEach(async () => {
      board = await open();
      await board.grant(GRANTS);
      await board.start();
    });
    afterEach(() => allInTurn([() => stopAll(started.splice(0)), () => board.close()]));
    const receiving = async (session) => {
      const receiver = await agyReceiver(board.envOf(critic), session);
      started.push(receiver);
      return receiver;
    };
    const isPresent = () => board.present(critic);

    test('a receiver armed after another of its session retires it: the earlier one ends as displaced by a newer receiver, handing nothing over, and the newer one alone hands the next message over', async ({ signal }) => {
      const earlier = await receiving('the-session');
      await eventually(signal, isPresent, (present) => present, 'the earlier receiver makes its member present');
      const newer = await receiving('the-session');
      const [earlierStatus] = await settles(signal, earlier.exited, 'the earlier receiver ends once a newer one is armed');
      assert.deepEqual([earlierStatus, JSON.parse(await earlier.stdout)], [0, { handedOver: [], failed: [], ended: 'newer-receiver' }]);
      const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'for the newer receiver']);
      const [newerStatus] = await settles(signal, newer.exited, 'the newer receiver ends once it has handed the message over');
      assert.deepEqual([newerStatus, await newer.stdout], [0, frameShown(posted, { from: builder, text: 'for the newer receiver', verifiedBy })]);
    });
  });
}

describe('where the receiver of an agy conversation is killed, one standing by for another conversation of the process hands the next message over', () => {
  /** How long each way of learning that the conversation has left takes: with agy's word the leases stay as they are by default, far longer than a case waits for a turn's. */
  const WAYS = {
    'as soon as agy keeps no folder of that conversation': { leases: {}, agyKeeps: ['stands-by'] },
    'a turn lease after it last served, where agy says nothing': { leases: { presence: 1_500, turn: 3_000 } },
  };
  for (const [when, { leases, agyKeeps }] of Object.entries(WAYS)) {
    test(when, async ({ signal }) => {
      const board = await newLocalBoard({ leases });
      const started = [];
      try {
        await board.grant(GRANTS);
        await board.start();
        const dataFolder = await scratch();
        for (const conversation of agyKeeps ?? []) await mkdir(path.join(dataFolder, 'brain', conversation), { recursive: true });
        const receiving = async (conversation) => {
          const receiver = await agyReceiver({ ...board.envOf(critic), ...(agyKeeps === undefined ? {} : { ANTIGRAVITY_APP_DATA_DIR: dataFolder }) }, conversation);
          started.push(receiver);
          return receiver;
        };
        const serving = await receiving('serves');
        await eventually(signal, () => board.present(critic), (present) => present, 'the first receiver serves');
        serving.child.kill('SIGKILL');
        await serving.exited;
        const other = await receiving('stands-by');
        const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'for the one left']);
        const [status] = await settles(signal, other.exited, 'the receiver standing by hands the message over');
        assert.deepEqual([status, await other.stdout], [0, frameOf(posted, 'for the one left')]);
      } finally {
        await allInTurn([() => stopAll(started), () => board.close()]);
      }
    });
  }
});

describe('a receiver that leaves the ask of a kept read waiting', () => {
  test('ends once it has handed a message over, though the board has not decided the read', async () => {
    const board = await newLocalBoard({ leases: { presence: 3000 } });
    let letGo;
    try {
      await board.grant(GRANTS);
      await board.start();
      const shownBefore = (await board.run(['post', '--from', builder, '--to', critic, 'shown before'])).value;
      const waiting = (await board.run(['post', '--from', builder, '--to', critic, 'waiting'])).value;
      letGo = await board.holdDelivery();
      const reading = await runCommand('board-read', ['--as', critic, '--harness', 'codex', '--timeout', '500'], board.envOf(critic), { stdin: harnessEvent('codex', 'UserPromptSubmit', { prompt: frameOf(shownBefore, 'shown before') }) });
      assert.equal(reading.status, 0, reading.stderr);
      const ended = await runCommand('board-receive', ['--as', critic, '--harness', 'pi', '--session', 'the-session'], board.envOf(critic));
      const outcome = JSON.parse(ended.stdout);
      assert.deepEqual([ended.status, outcome.handedOver.includes(waiting.id), outcome.ended], [0, true, 'handed-over'], 'it ended while the forwarder was still held, within the watchdog');
    } finally {
      await allInTurn([() => letGo?.(), board.close]);
    }
  });
});
