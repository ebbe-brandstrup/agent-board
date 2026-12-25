import { afterEach, test, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { FORWARDER_LOG, ForwarderFailed, forwarderStarter } from '../src/local/forwarder-starter.mjs';
import { isStartOutput } from '../src/local/start-output.mjs';
import { linesSaid } from './support/places/local/forwarder-output.mjs';
import { readForwarderLease, takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeBoardFolder } from '../src/local/board-folders.mjs';
import { leaseSlice } from '../src/forwarder/liveness.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { steppedClock, virtualClock } from './support/values/clock.mjs';
import { commandPath } from './support/places/commands.mjs';
import { isRunning, runProcess } from './support/places/run-board.mjs';
import { boardProcesses, endBoardProcesses } from './support/places/local/started-forwarders.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { heldForwarderEnv } from './support/places/local/held-forwarder.mjs';

const newScratch = scratchFolders('board-starter-');
const AS_ROOT = userInfo().uid === 0 && 'root may write in every folder, whatever its owner or mode';
const started = [];
const helds = [];
afterEach(async () => {
  try {
    for (const held of helds.splice(0)) await held.close();
  } finally {
    for (const root of started.splice(0)) await endBoardProcesses(root);
  }
});
/** The held-forwarder fixture for a case, closed with the case (`heldForwarderEnv`). */
const heldForThisCase = async () => {
  const held = await heldForwarderEnv(await newScratch());
  helds.push(held);
  return held;
};

/**
 * A starter on a board folder in a scratch folder of its own, run from the package's own `board`
 * entry, or the command file `running` where given, with the environment of a command whose
 * configuration names that folder, and as `user` where given.
 */
async function starterOn({ root, leases = { forwarder: 4000, idle: 9000 }, clock = systemClock, user, running = commandPath('board'), env = {} } = {}) {
  const scratch = await newScratch();
  const board = root ?? path.join(scratch, 'board');
  const config = path.join(scratch, 'config.json');
  await writeFile(config, JSON.stringify({ folder: board }));
  if (root === undefined) started.push(board);
  const starter = forwarderStarter(board, { timing: timingOf(leases, clock), running, env: { ...process.env, BOARD_CONFIG: config, BOARD_STATE: path.join(scratch, 'state'), ...env }, ...(user === undefined ? {} : { user }) });
  return { starter, root: board, clock, leases };
}

/** The board's output file and the start outputs in the board folder `root`. */
const outputFiles = async (root) => (await readdir(root)).filter((name) => name === FORWARDER_LOG || isStartOutput(name)).sort();

/** Resolves once the starter has begun a start on `root`, past its look at the leases: the started forwarder's output file is made. */
const startBegun = (signal, root) => eventually(signal, async () => (await readdir(root)).filter(isStartOutput), (startOutputs) => startOutputs.length > 0, 'a start has begun');

/**
 * Resolves to `answer()` once it is given, moving `clock` on by `step` each time the starter sleeps on
 * it unanswered, and only then: a step taken while the starter works between two sleeps would move its time on
 * past what the case meant, such as past the slice after its answer.
 */
const answeredAsItsClockPasses = (signal, clock, step, answer) => eventually(signal, async () => {
  const given = answer();
  if (given === undefined && clock.sleeping() > 0) clock.advance(step);
  return given;
}, (answered) => answered !== undefined, 'the starter answers once one forwarder lease has passed on its clock');

/** The arguments process `pid` runs with, as the operating system lists them. */
async function argumentsOf(pid) {
  const { stdout } = await runProcess('ps', ['-o', 'args=', '-p', String(pid)], { env: process.env });
  return stdout.trim();
}

/** Another forwarder's lease, live until a time far ahead of any run. */
const anothersLease = async (root) => {
  await makeBoardFolder(root, boardFolder(root).forwarders);
  await takeForwarderLease(boardFolder(root), { holder: 'another', length: 60_000, pid: '1' }, { clock: virtualClock(msOfTime('2100-01-01T00:00:00.000Z')) });
};

test("a board folder that is not there yet is made and a forwarder is started in it, with the environment it was given, which takes the lease, its output kept as the board's output file, and ends after the idle lease it was given", async ({ signal }) => {
  const idle = 3000;
  const { starter, root } = await starterOn({ leases: { forwarder: 4000, idle } });
  assert.equal(await starter.ensure(), true);
  assert.ok((await stat(root)).isDirectory());
  const { pid } = await readForwarderLease(boardFolder(root));
  assert.match(await argumentsOf(pid), new RegExp(` --idle ${idle}( |$)`), 'the forwarder runs with the idle lease it was given');
  const lines = () => linesSaid(path.join(root, FORWARDER_LOG));
  const said = await eventually(signal, lines, (each) => each.some(({ stopped }) => stopped !== undefined), 'the forwarder ends once idle for the idle lease');
  assert.deepEqual([said[0], said.at(-1)], [{ forwarding: root }, { stopped: root }]);
});

test('a forwarder whose lease is live is left alone: the starter answers that the board has one, starts none and leaves the board folder as it was', async () => {
  const { starter, root } = await starterOn();
  await anothersLease(root);
  assert.equal(await starter.ensure(), true);
  assert.deepEqual([await readdir(root), await readdir(path.join(root, 'forwarders')), await boardProcesses(root)], [['forwarders'], ['lease'], []]);
});

test("a forwarder refused before it holds a lease leaves why in the board's output file, which its starter tells for one forwarder lease, starting none, and then starts one again", { skip: AS_ROOT }, async () => {
  const { starter, root, clock, leases } = await starterOn({ clock: steppedClock(await aFreshFilesTime()) });
  await mkdir(root);
  await mkdir(path.join(root, 'forwarders'), { mode: 0o555 });
  const toldItsRefusal = (error) => error instanceof ForwarderFailed && error.message.includes('the forwarder was refused board-failed: EACCES');
  const output = path.join(root, FORWARDER_LOG);
  try {
    await assert.rejects(starter.ensure(), toldItsRefusal);
    assert.match(await readFile(output, 'utf8'), /"refused":"board-failed"/);
    const refusedOutput = await stat(output);
    const untilWritten = Math.round(refusedOutput.mtimeMs) - clock.now();
    assert.ok(untilWritten >= 0, `the starter's clock starts before the refusal is written, by ${untilWritten} ms`);
    clock.advance(untilWritten + leases.forwarder - 1);
    await assert.rejects(starter.ensure(), toldItsRefusal);
    assert.equal((await stat(output)).ino, refusedOutput.ino, 'not started again within the lease');
    clock.advance(1);
    await assert.rejects(starter.ensure(), toldItsRefusal);
    assert.notEqual((await stat(output)).ino, refusedOutput.ino, 'started again once the lease has passed');
  } finally {
    await chmod(path.join(root, 'forwarders'), 0o755);
  }
});

test("a refusal that ends a long output file is read from the file's end, and told, starting none", async () => {
  const { starter, root, clock } = await starterOn({ clock: steppedClock() });
  await mkdir(root);
  const output = path.join(root, FORWARDER_LOG);
  const earlierRun = `${JSON.stringify({ forwarding: root })}\n`.repeat(4096);
  await writeFile(output, `${earlierRun}{"refused":"board-failed","why":"at the end of a long output"}\n`);
  await utimes(output, clock.now() / 1000, clock.now() / 1000);
  const before = await stat(output);
  await assert.rejects(starter.ensure(), (error) => error instanceof ForwarderFailed && error.message.includes('the forwarder was refused board-failed: at the end of a long output'));
  assert.equal((await stat(output)).ino, before.ino, 'none started');
});

test("a forwarder that loses the lease to another's does not replace the winner's output file, and leaves no file of its own", async ({ signal }) => {
  const held = await heldForThisCase();
  const { starter, root } = await starterOn({ env: held.env });
  await mkdir(root);
  await writeFile(path.join(root, FORWARDER_LOG), 'the winner says this\n');
  const asked = starter.ensure();
  await startBegun(signal, root);
  await anothersLease(root);
  assert.equal(await settles(signal, asked, 'the starter answers once a lease is live'), true);
  const loser = await eventually(signal, held.pid, Boolean, 'the started forwarder is held');
  await held.letGo(signal);
  await eventually(signal, () => isRunning(loser), (running) => !running, 'the forwarder that lost has ended');
  assert.deepEqual(await outputFiles(root), [FORWARDER_LOG]);
  assert.equal(await readFile(path.join(root, FORWARDER_LOG), 'utf8'), 'the winner says this\n');
});

test('askings that overlap share one attempt, so a command that asks twice at once starts one forwarder', async ({ signal }) => {
  const held = await heldForThisCase();
  const { starter, root } = await starterOn({ env: held.env });
  await mkdir(root);
  try {
    const asked = [starter.ensure(), starter.ensure(), starter.ensure()];
    assert.ok(asked.every((each) => each === asked[0]), 'one attempt answers every asking');
    await startBegun(signal, root);
    await anothersLease(root);
    assert.deepEqual(await Promise.all(asked), [true, true, true]);
  } finally {
    await held.letGo(signal);
  }
});

test('a forwarder that has neither taken the lease nor ended within one forwarder lease is left running: the starter answers that none could be had, and the forwarder takes the lease once it runs', async ({ signal }) => {
  const held = await heldForThisCase();
  const { starter, root, clock, leases } = await starterOn({ leases: { forwarder: 1000, idle: 9000 }, clock: steppedClock(), env: held.env });
  let answer;
  const asked = starter.ensure().then((given) => { answer = { given }; });
  const { pid } = await eventually(signal, async () => ({ pid: await held.pid(), answered: answer !== undefined }), (seen) => seen.pid !== undefined || seen.answered, 'the started forwarder is held, its process id written');
  assert.notEqual(pid, undefined, `the starter started a forwarder before it answered ${JSON.stringify(answer)}`);
  await answeredAsItsClockPasses(signal, clock, leases.forwarder, () => answer);
  await asked;
  assert.deepEqual([answer.given, await isRunning(pid)], [false, true], 'the starter answered none, and left the forwarder running');
  await held.letGo(signal);
  await eventually(signal, async () => (await readForwarderLease(boardFolder(root)))?.pid, (leased) => leased === String(pid), 'the forwarder left running takes the lease');
});

test('a starter whose started forwarder has not claimed the board within one forwarder lease starts no other within a slice of its answer, however often it is asked', async ({ signal }) => {
  const held = await heldForThisCase();
  const { starter, root, clock, leases } = await starterOn({ leases: { forwarder: 1000, idle: 9000 }, clock: steppedClock(), env: held.env });
  let answer;
  starter.ensure().then((given) => { answer = given; });
  await eventually(signal, held.pid, Boolean, 'the started forwarder is held');
  await answeredAsItsClockPasses(signal, clock, leases.forwarder, () => answer);
  for (let ask = 0; ask < 3; ask += 1) {
    clock.advance(leaseSlice(leases.forwarder) / 4);
    assert.equal(await starter.ensure(), false, `ask ${ask}`);
  }
  assert.deepEqual(await boardProcesses(root), [await held.pid()], 'the held forwarder is the one process in the board folder');
});

test('a board folder another user owns is left alone, though its user may write in it: nothing is started and nothing of a forwarder is written in it', async () => {
  const { starter, root } = await starterOn({ user: userInfo().uid + 1 });
  await mkdir(root);
  assert.deepEqual([await starter.ensure(), await readdir(root)], [false, []]);
});

test('a board folder its owner may not write in has no forwarder: the starter answers that none could be had, and starts none', { skip: AS_ROOT }, async () => {
  const { starter, root } = await starterOn();
  await mkdir(root, { mode: 0o555 });
  try {
    assert.deepEqual([await starter.ensure(), await readdir(root)], [false, []]);
  } finally {
    await chmod(root, 0o755);
  }
});

test("a forwarder whose output cannot become the board's output file, as where a folder is in its place, says so on its own output and forwards", async ({ signal }) => {
  const { starter, root } = await starterOn();
  await mkdir(root);
  const inTheWay = path.join(root, FORWARDER_LOG);
  await mkdir(inTheWay, { recursive: true });
  await writeFile(path.join(inTheWay, 'a file'), '');
  assert.equal(await starter.ensure(), true);
  const [own] = (await outputFiles(root)).filter((name) => name !== FORWARDER_LOG);
  const lines = () => linesSaid(path.join(root, own));
  const said = await eventually(signal, lines, (each) => each.some(({ forwarding }) => forwarding !== undefined), 'the forwarder says what it forwards');
  assert.deepEqual(said.map((line) => Object.keys(line)[0]), ['failed', 'forwarding'], JSON.stringify(said));
  assert.equal(said[0].failed.at, 'the output files of the forwarders started on the board');
  assert.equal((await readForwarderLease(boardFolder(root))).released, undefined, 'the forwarder still holds the board');
});

/** The time the file system gives a file made now, on the machine's clock, which the board's own output file is stamped by. */
async function aFreshFilesTime() {
  const fresh = path.join(await newScratch(), 'a fresh file');
  await writeFile(fresh, '');
  return Math.floor((await stat(fresh)).mtimeMs);
}
