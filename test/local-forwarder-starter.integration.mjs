import { test, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { FORWARDER_LOG, forwarderStarter } from '../src/local/forwarder-starter.mjs';
import { forwarderRecord, serialiseForwarderRecord } from '../src/local/forwarder-record.mjs';
import { writeInBoard } from '../src/local/board-folders.mjs';
import { leaseSlice } from '../src/forwarder/liveness.mjs';
import { timingOf } from '../src/timing.mjs';
import { steppedClock } from './support/values/clock.mjs';
import { fakeBoardEntryIn, TOLD } from './support/places/local/fake-board-entry.mjs';
import { isRunning } from './support/places/local/started-forwarders.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-starter-');
const LEASES = { forwarder: 4000, idle: 9000 };
const AS_ROOT = userInfo().uid === 0 && 'root may write in every folder, whatever its owner or mode';

/** A starter on a board folder in a scratch folder of its own, run from a stand-in `board` entry, on a clock that moves only when the case moves it. */
async function starterOn({ root, env = {} } = {}) {
  const scratch = await newScratch();
  const fake = await fakeBoardEntryIn(scratch);
  const clock = steppedClock();
  const board = root ?? path.join(scratch, 'board');
  return { ...fake, scratch, clock, root: board, starter: forwarderStarter(board, { timing: timingOf(LEASES, clock), running: fake.running, env }) };
}

/** The lease a forwarder leaves in the board folder `root` once it holds the board: live from now, naming process `pid`. */
const leaseOf = (root, clock, pid) => ({ forwarders: path.join(root, 'forwarders'), holder: `held-by-${pid}`, now: clock.now(), length: LEASES.forwarder, pid });

test('a board folder that is not there yet is made and a forwarder is started on it, in that folder, with the idle lease the board gives and the environment it was given', async () => {
  const { starter, runs, root } = await starterOn({ env: { [TOLD]: 'as given' } });
  assert.equal(await starter.ensure(), false);
  const [run, ...more] = await runs();
  assert.deepEqual([run.args, run.told, run.cwd, more.length], [['forward', '--watch', '200', '--idle', '9000'], 'as given', await realpath(root), 0]);
  assert.ok((await stat(root)).isDirectory());
});

test('a forwarder whose lease is live is left alone, and nothing is started until the lease lapses', async () => {
  const { starter, root, clock, runs } = await starterOn();
  await writeInBoard(root, path.join(root, 'forwarders', 'live.json'), serialiseForwarderRecord(forwarderRecord('live', clock.now(), LEASES.forwarder)), clock.now);
  assert.equal(await starter.ensure(), true);
  clock.advance(LEASES.forwarder);
  assert.equal(await starter.ensure(), false, 'once the lease lapses a forwarder is started, and waited for until it ends without a lease, as the first asking would have done');
  assert.equal((await runs()).length, 1, 'one forwarder started, once the lease lapsed');
});

test('a board folder another user owns is left alone, though its user may write in it: nothing is started and nothing of a forwarder is written in it', { skip: AS_ROOT }, async () => {
  // The system's shared temporary folder: root owns it, and every user may write in it, so only the owner check keeps the starter out.
  const root = await realpath('/tmp');
  assert.notEqual((await stat(root)).uid, userInfo().uid, 'the folder is owned by another user');
  const { starter, runs } = await starterOn({ root });
  const ofAForwarder = async () => (await readdir(root)).filter((name) => name.includes(FORWARDER_LOG) || name === 'forwarders');
  const before = await ofAForwarder();
  assert.deepEqual([await starter.ensure(), await runs(), await ofAForwarder()], [false, [], before]);
});

test('a forwarder that could not start is tried again once in each slice of its lease, however often it is asked for', async () => {
  const { starter, runs, clock } = await starterOn();
  for (let asked = 0; asked < 5; asked += 1) assert.equal(await starter.ensure(), false);
  assert.equal((await runs()).length, 1, 'once for the five askings');
  clock.advance(leaseSlice(LEASES.forwarder));
  assert.equal(await starter.ensure(), false);
  assert.equal((await runs()).length, 2, 'once more in the next slice');
});

test('a command run through a link to the entry starts the entry beside the one the link names', async () => {
  const { folder, runs, clock, scratch } = await starterOn();
  const linked = path.join(scratch, 'links');
  await mkdir(linked);
  await symlink(path.join(folder, 'board.mjs'), path.join(linked, 'board-link'));
  const starter = forwarderStarter(path.join(scratch, 'board'), { timing: timingOf(LEASES, clock), running: path.join(linked, 'board-link'), env: {} });
  await starter.ensure();
  assert.equal((await runs()).length, 1);
});

test('askings that overlap share one attempt, so a command that asks twice at once starts one forwarder', async () => {
  const { starter, runs } = await starterOn();
  assert.deepEqual(await Promise.all([starter.ensure(), starter.ensure(), starter.ensure()]), [false, false, false]);
  assert.equal((await runs()).length, 1);
});

test('a board folder its owner may not write in has no forwarder: the starter answers that none could be had, and starts none', { skip: AS_ROOT }, async () => {
  const { starter, runs, root } = await starterOn();
  await mkdir(root, { mode: 0o555 });
  try {
    assert.deepEqual([await starter.ensure(), await runs()], [false, []]);
  } finally {
    await chmod(root, 0o755);
  }
});

test('a forwarder that neither takes the lease nor ends within one forwarder lease is given up on and ended: the starter answers that none could be had', async ({ signal }) => {
  const { starter, runs, clock, scratch, behave } = await starterOn();
  const letGo = path.join(scratch, 'let-go');
  await behave({ waitFor: letGo });
  try {
    const asked = starter.ensure();
    const [{ pid }] = await eventually(signal, runs, (started) => started.length === 1, 'the forwarder has started');
    clock.advance(LEASES.forwarder);
    assert.equal(await settles(signal, asked, 'the starter answers once one forwarder lease has passed'), false);
    await eventually(signal, () => isRunning(pid), (running) => !running, 'the forwarder given up on is ended, though nothing let it go');
  } finally {
    await writeFile(letGo, '');
    for (const { pid } of await runs()) await eventually(signal, () => isRunning(pid), (running) => !running, 'the forwarder given up on ends once it is let go');
  }
});

test("a forwarder that fails before it says anything leaves why, from its standard error, in the board's output file", async () => {
  const { starter, root, behave } = await starterOn();
  await behave({ stderr: 'why it could not run', exit: 1 });
  assert.equal(await starter.ensure(), false);
  assert.match(await readFile(path.join(root, FORWARDER_LOG), 'utf8'), /why it could not run/);
});

test("the output of a forwarder that takes the lease is kept as the board's output file", async () => {
  const { starter, root, clock, behave } = await starterOn();
  await behave({ stdout: 'the winner says this', lease: leaseOf(root, clock, 'own'), exit: 0 });
  assert.equal(await starter.ensure(), true);
  assert.equal(await readFile(path.join(root, FORWARDER_LOG), 'utf8'), 'the winner says this\n');
});

test("a forwarder that loses the lease to another's does not replace the winner's output file, and leaves no file of its own", async () => {
  const { starter, root, clock, behave } = await starterOn();
  await writeInBoard(root, path.join(root, FORWARDER_LOG), 'the winner says this\n', clock.now);
  await behave({ stdout: 'the loser says this', lease: leaseOf(root, clock, 'another'), exit: 1 });
  assert.equal(await starter.ensure(), true);
  assert.equal(await readFile(path.join(root, FORWARDER_LOG), 'utf8'), 'the winner says this\n');
  assert.deepEqual((await readdir(root)).filter((name) => name.includes(FORWARDER_LOG)), [FORWARDER_LOG]);
});

test('a failure after the forwarder was started, such as its output file not being kept, is an error the starter gives, not an answer that none could be had', async () => {
  const { starter, root, behave } = await starterOn();
  await behave({ exit: 1 });
  const inTheWay = path.join(root, FORWARDER_LOG);
  await mkdir(inTheWay, { recursive: true });
  await writeFile(path.join(inTheWay, 'a file'), '');
  await assert.rejects(starter.ensure(), (error) => typeof error.syscall === 'string' && error.syscall === 'rename');
});
