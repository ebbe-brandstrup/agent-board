import { describe, test, beforeEach, afterEach, eventually } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile, rm, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { leasedForwarderPids } from './local/started-forwarders.mjs';
import { liveForwarderRecords } from './local/forwarder-liveness.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { agyPluginPath, commandPath } from './commands.mjs';
import { runProcess, startSupervised } from './run-board.mjs';
import { scratchFolders } from './scratch.mjs';

const newScratch = scratchFolders('board-started-');
const FORWARDER_LOG = 'forwarder.log';

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
};

describe('a command that finds no forwarder starts one', () => {
  let board;
  let forwarders;
  beforeEach(async () => {
    board = await newLocalBoard();
    forwarders = boardFolder(board.folder).forwarders;
    await board.grant(GRANTS);
    await board.allowForwarders();
  });
  afterEach(() => board.close());

  const post = (text) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text]);
  const logLines = async () => (await readFile(path.join(board.folder, FORWARDER_LOG), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

  test('many commands begun at once leave one lease and one forwarder process', async () => {
    const answers = await Promise.all(Array.from({ length: 8 }, (_, index) => post(`at once ${index}`)));
    assert.deepEqual(answers.map(({ value }) => value.queued), Array(8).fill(undefined));
    const live = await liveForwarderRecords(forwarders);
    assert.equal(live.length, 1);
    assert.deepEqual(await leasedForwarderPids(forwarders), [Number(live[0].pid)]);
  });

  test("the started forwarder's output file says what it forwards, and what the grants it decides by leave out", async ({ signal }) => {
    await board.writeGrantsText('broken', '{ not json');
    await post('start one');
    const lines = await eventually(signal, logLines, (said) => said.some((line) => line.grants !== undefined));
    assert.deepEqual(lines[0], { forwarding: board.folder });
    assert.deepEqual(lines.find((line) => line.grants !== undefined).grants.faults.map(({ table }) => table), ['broken.json']);
  });

  test('a forwarder that ends idle is started again by the next command, which is delivered and not queued', async ({ signal }) => {
    const idle = await newLocalBoard({ leases: { idle: 300 } });
    try {
      await idle.grant(GRANTS);
      await idle.allowForwarders();
      const first = await idle.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'one']);
      assert.equal(first.value.queued, undefined);
      const [started] = await leasedForwarderPids(boardFolder(idle.folder).forwarders);
      await eventually(signal, () => isRunning(started), (running) => !running, 'the forwarder ends once the board has been idle for its idle lease');
      assert.deepEqual(await liveForwarderRecords(boardFolder(idle.folder).forwarders), []);
      const second = await idle.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'two']);
      assert.equal(second.value.queued, undefined);
      assert.notDeepEqual(await leasedForwarderPids(boardFolder(idle.folder).forwarders), [started]);
    } finally {
      await idle.close();
    }
  });

  test('a forwarder started by the receiver of the agy plugin, run as a hook, outlives the hook and its process group', async ({ signal }) => {
    const hook = String.raw`const { spawn } = require('node:child_process');
const child = spawn(process.execPath, [process.argv[1], '--as', process.argv[2], '--harness', 'pi', '--session', 's', '--timeout', '1000'], { detached: true, stdio: 'ignore' });
console.log(child.pid);
setTimeout(() => {}, 60000);`;
    const standIn = await startSupervised(process.execPath, ['-e', hook, path.join(agyPluginPath(), 'board-receive.mjs'), MEMBERS.critic], { env: board.envOf(), stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const group = Number(await firstLine(standIn.supervisor.stdout));
      const [forwarder] = await eventually(signal, () => leasedForwarderPids(forwarders), (pids) => pids.length > 0, 'the hook has started a forwarder');
      process.kill(-group, 'SIGKILL');
      await eventually(signal, () => isRunning(group), (running) => !running, 'the hook is gone');
      assert.ok(isRunning(forwarder), 'the forwarder runs on');
    } finally {
      await standIn.stop();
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

  test('a post answers queued with no-forwarder where the forwarders folder cannot be written, and leaves no forwarder running, its output saying why', async () => {
    const { status, value } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'nowhere to run']);
    assert.deepEqual([status, value.queued], [0, 'no-forwarder']);
    assert.deepEqual(await leasedForwarderPids(boardFolder(board.folder).forwarders), []);
    const log = await readFile(path.join(board.folder, FORWARDER_LOG), 'utf8');
    assert.match(log, /"refused":"board-failed"/);
  });

  test('a command that only reads starts the forwarder where it may, and a post queued before is then delivered', async ({ signal }) => {
    const queued = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'waits for a forwarder']);
    assert.equal(queued.value.queued, 'no-forwarder');
    await board.allowForwarders();
    assert.equal((await board.run(['present', MEMBERS.critic])).status, 0);
    assert.equal((await leasedForwarderPids(boardFolder(board.folder).forwarders)).length, 1);
    await eventually(signal, () => board.run(['facts', queued.value.id, '--as', MEMBERS.critic]), ({ value }) => typeof value.delivered === 'string');
  });
});

describe('the command the board is run from', () => {
  test('a board command run through a link to the entry starts the forwarder from the entry the link names', async () => {
    const board = await newLocalBoard();
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const linked = path.join(await newScratch(), 'board-link');
      await symlink(commandPath('board'), linked);
      const { status, stdout } = await runProcess(process.execPath, [linked, 'post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'by link'], { env: board.envOf() });
      assert.deepEqual([status, JSON.parse(stdout).queued], [0, undefined]);
      assert.equal((await leasedForwarderPids(boardFolder(board.folder).forwarders)).length, 1);
    } finally {
      await board.close();
    }
  });

  test('the first command on a board folder that does not exist yet starts the forwarder', async () => {
    const board = await newLocalBoard();
    try {
      await board.allowForwarders();
      await rm(board.folder, { recursive: true });
      const { status } = await board.run(['heartbeat', '--as', MEMBERS.builder]);
      assert.equal(typeof status, 'number');
      assert.equal((await stat(board.folder)).isDirectory(), true);
      assert.equal((await leasedForwarderPids(boardFolder(board.folder).forwarders)).length, 1);
    } finally {
      await board.close();
    }
  });
});
