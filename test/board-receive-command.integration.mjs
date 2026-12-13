import { describe, test, beforeEach, afterEach, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { commandPath } from './support/places/commands.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';
import { allInTurn, killIfRunning, runCommand, startSupervised, stopAll, textOf } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { frameShown } from './support/values/frames.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeOwnFolder, ownFoldersOf } from '../src/local/board-folders.mjs';
import { MemberId } from '../src/member-id.mjs';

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

/** Starts an agy-row receiver of the critic on `session`, which runs until it ends or the case does; `stdout` resolves to what it printed. */
async function agyReceiver(env, session) {
  const receiver = await startSupervised(process.execPath, [RECEIVE, '--as', critic, '--harness', 'agy', '--session', session], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  return { ...receiver, stdout: textOf(receiver.supervisor.stdout) };
}

/**
 * A process standing for a harness session: it runs `command` through `sh -c` as its child, as a
 * harness runs a hook, with the child's standard input a pipe the session holds and never writes, and
 * runs until it is killed. It prints the child's process id.
 */
const SESSION = "const child = require('node:child_process').spawn('/bin/sh', ['-c', process.argv[1]], { stdio: ['pipe', 'ignore', 'ignore'] }); process.stdout.write(String(child.pid)); setInterval(() => {}, 60000);";

const quoted = (part) => `'${part.replaceAll("'", "'\\''")}'`;

test('a bad invocation exits 1, never the 2 a harness reads as its own signal, with the reason on standard error', async () => {
  const { status, stdout, stderr } = await runCommand('board-receive', ['--as', critic, '--harness', 'claud'], process.env);
  assert.deepEqual([status, JSON.parse(stdout).refused], [1, 'bad-invocation']);
  assert.match(stderr, /there is no harness "claud"/);
});

describe('board-receive on a local board', () => {
  let board;
  const started = [];
  const receivers = [];
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => allInTurn([() => stopAll(started.splice(0)), ...receivers.splice(0).map((pid) => () => killIfRunning(pid)), () => board.close()]));

  const env = () => board.envOf(critic);
  const post = async (text) => (await board.run(['post', '--from', builder, '--to', critic, text])).value;
  const isPresent = async () => (await board.run(['present', critic])).value.present;
  const receive = (args, stdin = '') => runCommand('board-receive', ['--as', critic, ...args], env(), { stdin });
  const waitingReceiver = async (receiverSession) => {
    const receiver = await agyReceiver(env(), receiverSession);
    started.push(receiver);
    return receiver;
  };
  /** Starts a session process whose child runs `command`; resolves to the session and its child's id. */
  const session = async (command) => {
    const sessionProcess = await startSupervised(process.execPath, ['-e', SESSION, command], { env: env(), stdio: ['ignore', 'pipe', 'ignore'] });
    started.push(sessionProcess);
    const [pid] = await once(sessionProcess.supervisor.stdout, 'data');
    receivers.push(Number(pid));
    return sessionProcess;
  };
  /** The command line that runs an agy-row receiver on `session`, its outcome written to `out`. */
  const agyReceiverInto = (out, receiverSession) => `exec ${[process.execPath, RECEIVE, '--as', critic, '--harness', 'agy', '--session', receiverSession].map(quoted).join(' ')} > ${quoted(out)}`;
  const outcomeIn = (signal, out) => eventually(signal, () => readFile(out, 'utf8').catch(() => ''), (text) => text !== '', 'the receiver prints its outcome').then((text) => JSON.parse(text));

  test("A4 fed Claude Code's UserPromptSubmit, whose prompt shows a message, a receiver writes read for that message, then hands over the next one with exit 2", async () => {
    const [first, second] = [await post('one'), await post('two')];
    const prompt = `Stop hook blocking error from command "SessionStart:startup": ${frameOf(first, 'one')}`;
    const { status, stdout, stderr } = await receive(['--harness', 'claude'], harnessEvent('claude', 'UserPromptSubmit', { prompt }));
    assert.deepEqual([status, JSON.parse(stdout), stderr], [2, { read: [first.id], queued: [], refused: [], handedOver: [second.id], failed: [], ended: 'handed-over' }, frameOf(second, 'two')]);
    assert.equal(typeof (await board.run(['facts', first.id, '--as', critic])).value.read, 'string');
  });

  test("A4 fed the text of pi's input event, which shows a message, a receiver writes read for that message, then hands over the next one as its text", async () => {
    const [first, second] = [await post('one'), await post('two')];
    const { status, stdout } = await receive(['--harness', 'pi', '--session', 'a-pi-session'], frameOf(first, 'one'));
    assert.deepEqual([status, JSON.parse(stdout)], [0, { read: [first.id], queued: [], refused: [], handedOver: [second.id], failed: [], ended: 'handed-over', text: frameOf(second, 'two') }]);
    assert.equal(typeof (await board.run(['facts', first.id, '--as', critic])).value.read, 'string');
  });

  test('A5 a receiver whose session dies while it waits ends by itself, handing nothing over', async ({ signal }) => {
    const out = path.join(await scratch(), 'outcome.json');
    const dying = await session(agyReceiverInto(out, 'a-session'));
    await eventually(signal, isPresent, (present) => present, "the receiver makes its member present");
    dying.kill('SIGKILL');
    const outcome = await outcomeIn(signal, out);
    assert.deepEqual([outcome.ended, outcome.handedOver], ['session-ended', []]);
  });

  test("A5 a receiver started after its session died does not arm, so the member's live receiver keeps the member and hands the next message over", async ({ signal }) => {
    const live = await waitingReceiver('the-live-session');
    await eventually(signal, isPresent, (present) => present, "the live receiver makes its member present");
    const out = path.join(await scratch(), 'outcome.json');
    const dead = await session(`read line; ${agyReceiverInto(out, 'the-dead-session')}`);
    dead.kill('SIGKILL');
    assert.equal((await outcomeIn(signal, out)).ended, 'session-ended');
    const posted = await post('for the live session');
    const [status] = await settles(signal, live.exited, 'the live receiver ends once it has handed the message over');
    assert.deepEqual([status, (await live.stdout).startsWith(`Message ${posted.id} `)], [0, true]);
  });

  test('A15 a receiver stopped by SIGTERM, SIGINT or SIGHUP ends as stopped, and its member is not present once it has ended', async ({ signal }) => {
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      const receiver = await waitingReceiver(`stopped-by-${name}`);
      await eventually(signal, isPresent, (present) => present, `the receiver to be stopped by ${name} makes its member present`);
      receiver.kill(name);
      await settles(signal, receiver.exited, `the receiver ends on ${name}`);
      assert.deepEqual([JSON.parse(await receiver.stdout).ended, await isPresent()], ['stopped', false], name);
    }
  });

  test('a receiver whose wake record the local board cannot open refuses as board-failed with exit 1, handing nothing over, and leaves the message for a receiver that can open it', async () => {
    const posted = await post('unrecorded');
    const own = await ownFoldersOf(boardFolder(board.folder), MemberId.parse(critic));
    await makeOwnFolder(own, own.wakes);
    const failed = await receive(['--harness', 'agy', '--session', 'a-session']);
    assert.deepEqual([failed.status, JSON.parse(failed.stdout).refused], [1, 'board-failed']);
    await rmdir(own.wakes);
    const next = await receive(['--harness', 'agy', '--session', 'a-session']);
    assert.deepEqual([next.status, next.stdout.startsWith(`Message ${posted.id} `)], [0, true]);
  });
});

for (const [kind, { open, verifiedBy }] of Object.entries(BOARDS)) {
  describe(`A5 one receiver per member, the newest, on the ${kind} board`, () => {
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
    const isPresent = async () => (await board.run(['present', critic])).value.present;

    test('a receiver armed after another retires it: the earlier one ends as displaced by a newer receiver, handing nothing over, and the newer one alone hands the next message over', async ({ signal }) => {
      const earlier = await receiving('the-earlier-session');
      await eventually(signal, isPresent, (present) => present, 'the earlier receiver makes its member present');
      const newer = await receiving('the-newer-session');
      const [earlierStatus] = await settles(signal, earlier.exited, 'the earlier receiver ends once a newer one is armed');
      assert.deepEqual([earlierStatus, JSON.parse(await earlier.stdout)], [0, { read: [], queued: [], refused: [], handedOver: [], failed: [], ended: 'newer-receiver' }]);
      const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'for the newer receiver']);
      const [newerStatus] = await settles(signal, newer.exited, 'the newer receiver ends once it has handed the message over');
      assert.deepEqual([newerStatus, await newer.stdout], [0, frameShown(posted, { from: builder, text: 'for the newer receiver', verifiedBy })]);
    });
  });
}
