import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { readForwarderLease, takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { readOutbox } from '../src/local/outbox.mjs';
import { parseRequestFileName } from '../src/forwarder/requests.mjs';
import { readLastPage } from '../src/local/view-reads.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { envOver } from './support/values/command-env.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { BEYOND_THE_WATCHDOG_MS, LAPSES_ONLY_WHEN_TOLD } from './support/places/case-boards.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardProcesses, signalAll } from './support/places/local/started-forwarders.mjs';
import { heldForwarderEnv } from './support/places/local/held-forwarder.mjs';
import { CRITICS_POSTS, criticsUnread, fixtureIn, leasedPids, markedPid, postDelivered, postOn, successorOf, theOneForwarder } from './support/places/local/started-forwarder-cases.mjs';
import { isRunning, isStopped, runBoard, runCommand, startWatched, valueOf } from './support/places/run-board.mjs';
import { THIS_HOST } from '../src/harness-process.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-started-takeover-');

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
    const board = await newLocalBoard({ leases: LAPSES_ONLY_WHEN_TOLD });
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { marker, env } = fixtureIn(await newScratch(), 'stop-in-renewal.mjs', 'BOARD_STOP_IN_RENEWAL_MARKER');
      const starting = runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'starts the first'], envOver(board.envOf(), env));
      const first = await markedPid(signal, marker);
      await eventually(signal, () => isStopped(first), Boolean, 'the first forwarder stops inside a renewal of its lease, having claimed the board');
      await board.lapseForwarderLease();
      const answer = await postOn(board, 'made while the first is stopped inside its renewal');
      assert.ok(answer.status === 0 && (typeof answer.value.thread === 'string' || answer.value.queued === 'no-forwarder'), JSON.stringify(answer));
      await eventually(signal, async () => (await board.run(['facts', answer.value.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', 'the post made while the first is stopped is delivered');
      assert.equal(valueOf(await starting).status, 0);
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
      const board = await newLocalBoard({ leases: LAPSES_ONLY_WHEN_TOLD });
      try {
        await board.grant(GRANTS);
        await before(signal, board);
        await board.allowForwarders();
        const { marker, env } = fixtureIn(await newScratch(), 'stop-in-record.mjs', 'BOARD_STOP_IN_RECORD_MARKER');
        const starting = runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'starts the first'], envOver(board.envOf(), { ...env, BOARD_STOP_IN_RECORD: step }));
        const first = await markedPid(signal, marker);
        await eventually(signal, () => isStopped(first), Boolean, `the first forwarder stops ${where}`);
        await board.lapseForwarderLease();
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
    const board = await newLocalBoard({ leases: LAPSES_ONLY_WHEN_TOLD });
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { marker, env } = fixtureIn(await newScratch(), 'stop-in-record.mjs', 'BOARD_STOP_IN_RECORD_MARKER');
      const starting = runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'starts the first'], envOver(board.envOf(), { ...env, BOARD_STOP_IN_RECORD: 'commit' }));
      const first = await markedPid(signal, marker);
      await eventually(signal, () => isStopped(first), Boolean, 'the first forwarder stops inside its commit');
      await board.lapseForwarderLease();
      const folder = boardFolder(board.folder);
      await takeForwarderLease(folder, { holder: 'ends-before-it-looks', length: BEYOND_THE_WATCHDOG_MS }, { clock: systemTiming.clock });
      await board.lapseForwarderLease();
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
      const namesTheOutsiderAsAnotherProcess = { holder: 'names-the-outsider', length: 1, pid: String(outsider.pid), identity: { host: THIS_HOST.host, startedAt: 'a start that is not its own' } };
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
  const heldEnv = () => envOver(board.envOf(), held.env);

  test('claims once it runs and delivers the post that started it, which was answered queued', async ({ signal }) => {
    const answer = valueOf(await runBoard(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'its forwarder is slow to claim'], heldEnv()));
    assert.deepEqual([answer.status, answer.value.queued], [0, 'no-forwarder'], JSON.stringify(answer));
    const late = await eventually(signal, held.pid, Boolean, 'the first forwarder is held');
    await eventually(signal, () => boardProcesses(board.folder), (pids) => pids.length === 1 && pids[0] === late, "the held forwarder is the one left in the board folder: any other the post's wait started ended at once, as forwarders may not run yet");
    await board.allowForwarders();
    await held.letGo(signal);
    await eventually(signal, () => leasedPids(board), (pids) => pids.includes(late), 'the forwarder that was slow to claim holds the lease');
    assert.equal((await board.run(['listen', '--as', MEMBERS.critic])).value.id, answer.value.id);
  });

  const waits = {
    'a listen': (env) => runBoard(['listen', '--as', MEMBERS.critic], env).then((done) => valueOf(done).value.id),
    "a receiver's wait": (env) => runCommand('board-receive', ['--as', MEMBERS.critic, '--harness', 'agy'], { ...env, ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'a-session' }) }).then(({ stdout }) => stdout.match(/^Message (\S+) /)?.[1]),
  };
  for (const [wait, waitedFor] of Object.entries(waits)) {
    test(`${wait} opened while no forwarder runs has one started while it waits, once the one its opening started is stopped without having claimed the board`, async ({ signal }) => {
      const queued = await postOn(board, 'queued before any forwarder may run');
      assert.equal(queued.value.queued, 'no-forwarder');
      await eventually(signal, () => boardProcesses(board.folder), (pids) => pids.length === 0, "the forwarder the queued post started has ended at once, as forwarders may not run yet, so none claims the board once they may");
      await board.allowForwarders();
      const waiting = waitedFor(heldEnv());
      const opening = await eventually(signal, held.pid, Boolean, 'the forwarder the opening started is held');
      process.kill(opening, 'SIGSTOP');
      assert.equal(await waiting, queued.value.id);
      assert.ok(await isStopped(opening), 'the forwarder the opening started is still stopped');
    });
  }
});
