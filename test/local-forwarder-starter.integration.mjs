import { afterEach, test, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FORWARDER_LOG, forwarderStarter } from '../src/local/forwarder-starter.mjs';
import { forwarderRecord, readForwarderRecords, serialiseForwarderRecord } from '../src/local/forwarder-record.mjs';
import { CLAIM_LOCK_FILE } from '../src/local/claim-lock.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { leaseSlice } from '../src/forwarder/liveness.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { steppedClock } from './support/values/clock.mjs';
import { commandPath } from './support/places/commands.mjs';
import { isRunning, runProcess } from './support/places/run-board.mjs';
import { boardProcesses, endBoardProcesses } from './support/places/local/started-forwarders.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-starter-');
const { DatabaseSync } = await loadSqlite();
const AS_ROOT = userInfo().uid === 0 && 'root may write in every folder, whatever its owner or mode';
const started = [];
afterEach(async () => {
  for (const root of started.splice(0)) await endBoardProcesses(root);
});

/**
 * A starter on a board folder in a scratch folder of its own, run from the package's own `board`
 * entry, or the command file `running` where given, with the environment of a command whose
 * configuration names that folder, and as `user` where given.
 */
async function starterOn({ root, leases = { forwarder: 4000, idle: 9000 }, clock = systemClock, user, running = commandPath('board') } = {}) {
  const scratch = await newScratch();
  const board = root ?? path.join(scratch, 'board');
  const config = path.join(scratch, 'config.json');
  await writeFile(config, JSON.stringify({ folder: board }));
  if (root === undefined) started.push(board);
  const starter = forwarderStarter(board, { timing: timingOf(leases, clock), running, env: { ...process.env, BOARD_CONFIG: config }, ...(user === undefined ? {} : { user }) });
  return { starter, root: board, clock, leases };
}

const outputFiles = async (root) => (await readdir(root)).filter((name) => name.includes(FORWARDER_LOG)).sort();

/** Holds the board's claim lock, so a forwarder started on it waits to take its lease, until `letGo()`. */
async function claimLockHeld(root) {
  await mkdir(path.join(root, 'forwarders'), { recursive: true });
  const lock = new DatabaseSync(path.join(root, 'forwarders', CLAIM_LOCK_FILE), { timeout: 0 });
  lock.exec('BEGIN IMMEDIATE');
  return { letGo: () => lock.close() };
}

/** Resolves once the starter has begun a start on `root`, past its look at the leases: the started forwarder's output file is made. */
const startBegun = (signal, root) => eventually(signal, async () => (await outputFiles(root)).filter((name) => name !== FORWARDER_LOG), (temporaries) => temporaries.length > 0, 'a start has begun');

/**
 * A folder holding a `board.mjs` that writes its own process id to `pid` in that folder and then
 * runs the package's `board` command as it is, writing `exited` as its process exits by itself. A
 * starter given it as its running command starts its forwarder from it, as the `board` entry beside
 * the running command, so a case learns the started forwarder's process from the forwarder itself,
 * as an event, rather than by listing processes. A process killed with SIGKILL writes no `exited`.
 *
 * @returns {Promise<{ running: string, pid: () => Promise<number | undefined>, exitedByItself: () => Promise<boolean> }>}
 *   the command file to give the starter; the process id the started forwarder wrote, undefined
 *   until it has; and whether it exited by itself
 */
async function entryWritingItsPid(scratch) {
  const folder = path.join(scratch, 'commands');
  await mkdir(folder);
  const written = path.join(folder, 'pid');
  const exited = path.join(folder, 'exited');
  const running = path.join(folder, 'board.mjs');
  await writeFile(running, `import { renameSync, writeFileSync } from 'node:fs';
process.on('exit', () => writeFileSync(${JSON.stringify(exited)}, ''));
writeFileSync(${JSON.stringify(`${written}.tmp`)}, String(process.pid));
renameSync(${JSON.stringify(`${written}.tmp`)}, ${JSON.stringify(written)});
await import(${JSON.stringify(pathToFileURL(commandPath('board')).href)});
`);
  return {
    running,
    pid: async () => Number(await readFile(written, 'utf8').catch(() => '')) || undefined,
    exitedByItself: () => stat(exited).then(() => true, () => false),
  };
}

/** The arguments process `pid` runs with, as the operating system lists them. */
async function argumentsOf(pid) {
  const { stdout } = await runProcess('ps', ['-o', 'args=', '-p', String(pid)], { env: process.env });
  return stdout.trim();
}

/** Another forwarder's lease, live until a time far ahead of any run. */
const anothersLease = (root) => writeFile(path.join(root, 'forwarders', 'another.json'), serialiseForwarderRecord(forwarderRecord('another', msOfTime('2100-01-01T00:00:00.000Z'), 60_000, '1')));

test("a board folder that is not there yet is made and a forwarder is started in it, with the environment it was given, which takes the lease, its output kept as the board's output file, and ends after the idle lease it was given", async ({ signal }) => {
  const idle = 3000;
  const { starter, root } = await starterOn({ leases: { forwarder: 4000, idle } });
  assert.equal(await starter.ensure(), true);
  assert.ok((await stat(root)).isDirectory());
  const [{ pid }] = await readForwarderRecords(path.join(root, 'forwarders'));
  assert.match(await argumentsOf(pid), new RegExp(` --idle ${idle}( |$)`), 'the forwarder runs with the idle lease it was given');
  const lines = async () => (await readFile(path.join(root, FORWARDER_LOG), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const said = await eventually(signal, lines, (each) => each.some(({ stopped }) => stopped !== undefined), 'the forwarder ends once idle for the idle lease');
  assert.deepEqual([said[0], said.at(-1)], [{ forwarding: root }, { stopped: root }]);
});

test('a forwarder whose lease is live is left alone: the starter answers that the board has one, starts none and leaves the board folder as it was', async () => {
  const { starter, root } = await starterOn();
  await mkdir(path.join(root, 'forwarders'), { recursive: true });
  await anothersLease(root);
  assert.equal(await starter.ensure(), true);
  assert.deepEqual([await readdir(root), await readdir(path.join(root, 'forwarders')), await boardProcesses(root)], [['forwarders'], ['another.json'], []]);
});

test("a forwarder that fails before it holds a lease leaves why in the board's output file, and is started again only once a slice of the forwarder lease has passed", { skip: AS_ROOT }, async () => {
  const { starter, root, clock, leases } = await starterOn({ clock: steppedClock() });
  await mkdir(root);
  await mkdir(path.join(root, 'forwarders'), { mode: 0o555 });
  try {
    assert.equal(await starter.ensure(), false);
    assert.match(await readFile(path.join(root, FORWARDER_LOG), 'utf8'), /board-failed/);
    await rm(path.join(root, FORWARDER_LOG));
    assert.deepEqual([await starter.ensure(), await outputFiles(root)], [false, []], 'not started again within the slice');
    clock.advance(leaseSlice(leases.forwarder));
    assert.deepEqual([await starter.ensure(), await outputFiles(root)], [false, [FORWARDER_LOG]], 'started again once the slice has passed');
  } finally {
    await chmod(path.join(root, 'forwarders'), 0o755);
  }
});

test("a forwarder that loses the lease to another's does not replace the winner's output file, and leaves no file of its own", async ({ signal }) => {
  const { starter, root } = await starterOn();
  const lock = await claimLockHeld(root);
  try {
    await writeFile(path.join(root, FORWARDER_LOG), 'the winner says this\n');
    const asked = starter.ensure();
    await startBegun(signal, root);
    await anothersLease(root);
    assert.equal(await settles(signal, asked, 'the starter answers once a lease is live'), true);
    assert.deepEqual(await outputFiles(root), [FORWARDER_LOG]);
    assert.equal(await readFile(path.join(root, FORWARDER_LOG), 'utf8'), 'the winner says this\n');
  } finally {
    lock.letGo();
  }
});

test('askings that overlap share one attempt, so a command that asks twice at once starts one forwarder', async ({ signal }) => {
  const { starter, root } = await starterOn();
  const lock = await claimLockHeld(root);
  try {
    const asked = [starter.ensure(), starter.ensure(), starter.ensure()];
    assert.ok(asked.every((each) => each === asked[0]), 'one attempt answers every asking');
    await startBegun(signal, root);
    await anothersLease(root);
    assert.deepEqual(await Promise.all(asked), [true, true, true]);
  } finally {
    lock.letGo();
  }
});

test('a forwarder that neither takes the lease nor ends within one forwarder lease is given up on and ended: the starter answers that none could be had', async ({ signal }) => {
  const entry = await entryWritingItsPid(await newScratch());
  const { starter, root, clock, leases } = await starterOn({ leases: { forwarder: 1000, idle: 9000 }, clock: steppedClock(), running: entry.running });
  const lock = await claimLockHeld(root);
  try {
    let answer;
    const asked = starter.ensure().then((given) => { answer = { given }; });
    const { pid } = await eventually(signal, async () => ({ pid: await entry.pid(), answered: answer !== undefined }), (seen) => seen.pid !== undefined || seen.answered, 'the started forwarder writes its process id');
    assert.notEqual(pid, undefined, `the starter started a forwarder before it answered ${JSON.stringify(answer)}`);
    await eventually(signal, async () => {
      clock.advance(leases.forwarder);
      return answer;
    }, (answered) => answered !== undefined, "the starter answers once one forwarder lease has passed on its clock");
    await asked;
    assert.equal(answer.given, false);
    await eventually(signal, () => isRunning(pid), (running) => !running, 'the forwarder given up on is ended, though the claim lock is still held');
    assert.equal(await entry.exitedByItself(), false, 'the forwarder was killed, not ended by itself');
  } finally {
    lock.letGo();
  }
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

test('a failure after the forwarder was started, such as its output file not being kept, is an error the starter gives, not an answer that none could be had', { skip: AS_ROOT }, async () => {
  const { starter, root } = await starterOn();
  await mkdir(root);
  await mkdir(path.join(root, 'forwarders'), { mode: 0o555 });
  const inTheWay = path.join(root, FORWARDER_LOG);
  await mkdir(inTheWay, { recursive: true });
  await writeFile(path.join(inTheWay, 'a file'), '');
  try {
    await assert.rejects(starter.ensure(), (error) => typeof error.syscall === 'string' && error.syscall === 'rename');
  } finally {
    await chmod(path.join(root, 'forwarders'), 0o755);
  }
});
