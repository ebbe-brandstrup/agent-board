import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { forwarderStarter } from '../src/local/forwarder-starter.mjs';
import { forwarderRecord, serialiseForwarderRecord } from '../src/local/forwarder-record.mjs';
import { writeInBoard } from '../src/local/board-folders.mjs';
import { leaseSlice } from '../src/forwarder/liveness.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './clock.mjs';
import { scratchFolders } from './scratch.mjs';

const newScratch = scratchFolders('board-starter-');
const LEASES = { forwarder: 4000, idle: 9000 };
const TOLD = 'TOLD_TO_THE_FORWARDER';

/** A folder whose `board.mjs` writes what it was run with to a file, and ends where `exitCode` says: the forwarder, as far as the starter can tell. */
async function fakeBoardIn(scratch, { exitCode }) {
  const log = path.join(scratch, 'runs.log');
  const entries = path.join(scratch, 'commands');
  await mkdir(entries);
  const script = `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), told: process.env.${TOLD}, limit: process.env.BOARD_FORWARDER_OUTPUT_LIMIT }) + '\\n');
process.exit(${exitCode});
`;
  await writeFile(path.join(entries, 'board.mjs'), script);
  const runs = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { running: path.join(entries, 'board.mjs'), entries, runs };
}

async function starterOn(scratch, { exitCode = 1, root = path.join(scratch, 'board'), env = {}, launch } = {}) {
  const fake = await fakeBoardIn(scratch, { exitCode });
  const clock = virtualClock();
  const timing = timingOf(LEASES, clock);
  return { ...fake, clock, root, starter: forwarderStarter(root, { timing, running: fake.running, env, launch }) };
}

test('a board folder that is not there yet is made and a forwarder is started on it, with the idle lease the board gives and the environment it was given', async () => {
  const scratch = await newScratch();
  const { starter, runs, root } = await starterOn(scratch, { env: { [TOLD]: 'as given' } });
  assert.equal(await starter.ensure(), false);
  const [run, ...more] = await runs();
  assert.deepEqual([run.args, run.told, more.length], [['forward', '--watch', '200', '--idle', '9000'], 'as given', 0]);
  assert.ok((await stat(root)).isDirectory());
});

test('a forwarder whose lease is live is left alone', async () => {
  const scratch = await newScratch();
  const launched = [];
  const { starter, root, clock } = await starterOn(scratch, { launch: async (what) => (launched.push(what), { pid: 1, ended: Promise.resolve() }) });
  await writeInBoard(root, path.join(root, 'forwarders', 'live.json'), serialiseForwarderRecord(forwarderRecord('live', clock.now(), LEASES.forwarder)), clock.now);
  assert.deepEqual([await starter.ensure(), launched], [true, []]);
});

test('a board folder another user owns is left alone, nothing started and nothing written in it', { skip: userInfo().uid === 0 && 'root owns every folder it can make' }, async () => {
  const scratch = await newScratch();
  const launched = [];
  const { starter } = await starterOn(scratch, { root: '/usr', launch: async (what) => (launched.push(what), { pid: 1, ended: Promise.resolve() }) });
  assert.deepEqual([await starter.ensure(), launched], [false, []]);
});

test('a forwarder that could not start is tried again once in each slice of its lease, however often it is asked for', async () => {
  const scratch = await newScratch();
  const { starter, runs, clock } = await starterOn(scratch);
  for (let asked = 0; asked < 5; asked += 1) assert.equal(await starter.ensure(), false);
  assert.equal((await runs()).length, 1, 'once for the five askings');
  clock.advance(leaseSlice(LEASES.forwarder));
  assert.equal(await starter.ensure(), false);
  assert.equal((await runs()).length, 2, 'once more in the next slice');
});

test('a command run through a link to the entry starts the entry beside the one the link names', async () => {
  const scratch = await newScratch();
  const { entries, runs, clock } = await starterOn(scratch);
  const linked = path.join(scratch, 'links');
  await mkdir(linked);
  await symlink(path.join(entries, 'board.mjs'), path.join(linked, 'board-link'));
  const starter = forwarderStarter(path.join(scratch, 'board'), { timing: timingOf(LEASES, clock), running: path.join(linked, 'board-link'), env: {} });
  await starter.ensure();
  assert.equal((await runs()).length, 1);
  await rm(linked, { recursive: true });
});

test('askings that overlap share one attempt, so a command that asks twice at once starts one forwarder', async () => {
  const scratch = await newScratch();
  const { starter, runs } = await starterOn(scratch);
  assert.deepEqual(await Promise.all([starter.ensure(), starter.ensure(), starter.ensure()]), [false, false, false]);
  assert.equal((await runs()).length, 1);
});
