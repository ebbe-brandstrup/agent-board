import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { timingOf } from '../src/timing.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardId } from '../src/ids.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { envOver } from './support/values/command-env.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { heldForwarderEnv } from './support/places/local/held-forwarder.mjs';
import { heldStartEnded, postOn, starterStillLooks } from './support/places/local/started-forwarder-cases.mjs';
import { commandPath } from './support/places/commands.mjs';
import { startWatched } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-started-deadline-');

describe('a wait with a timeout that asks for a forwarder', () => {
  test('ends at its timeout, while the forwarder its ask started is still being waited for by its starter', async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 8000 } });
    const scratch = await newScratch();
    const held = await heldForwarderEnv(scratch);
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const folder = boardFolder(board.folder);
      const anothers = await takeForwarderLease(folder, { holder: 'another', length: 60_000, pid: '1' }, { clock: systemTiming.clock });
      const port = openLocalBoard(board.folder, timingOf({ forwarder: 8000 }, systemTiming.clock), { running: commandPath('board'), env: envOver(board.envOf(), held.env) });
      await port.present(MemberId.parse(MEMBERS.critic));
      await anothers.release();
      assert.equal(await port.take(MemberId.parse(MEMBERS.critic), { timeout: 3000 }), undefined);
      const starter = await starterStillLooks({ board, held, scratch });
      assert.equal(starter.looks, true, `the wait ended while its ask's starter still looked for the held forwarder: ${JSON.stringify(starter.observed)}`);
    } finally {
      await heldStartEnded(signal, held);
      await board.close();
    }
  });
});

/** Each command with a time limit, run for 2 s, and what it prints once that has passed with no message. */
const TIMED_COMMANDS = {
  'a listen': { command: 'board', args: ['listen', '--as', MEMBERS.critic, '--timeout', '2000'], endedQuietly: (answer) => answer.none === true },
  'a receiver': { command: 'board-receive', args: ['--as', MEMBERS.critic, '--harness', 'agy', '--timeout', '2000'], env: { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'a-session' }) }, endedQuietly: (answer) => answer.ended === 'timeout' },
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
  test("ends a wait by the deadline, though the wait's own timeout comes later, while the forwarder its opening started is still being waited for", async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 8000 } });
    const scratch = await newScratch();
    const held = await heldForwarderEnv(scratch);
    try {
      await board.grant(GRANTS);
      await board.allowForwarders();
      const { clock } = systemTiming;
      const port = openLocalBoard(board.folder, timingOf({ forwarder: 8000 }, clock, { deadline: clock.now() + 2000 }), { running: commandPath('board'), env: envOver(board.envOf(), held.env) });
      assert.equal(await port.take(MemberId.parse(MEMBERS.critic), { timeout: 30_000 }), undefined);
      const starter = await starterStillLooks({ board, held, scratch });
      assert.equal(starter.looks, true, `the wait ended while its opening's starter still looked for the held forwarder: ${JSON.stringify(starter.observed)}`);
    } finally {
      await heldStartEnded(signal, held);
      await board.close();
    }
  });
});

describe("a read on a board given its command's deadline", () => {
  test("ends by the deadline, answered queued, while the forwarder its own ask started is still being waited for", async ({ signal }) => {
    const board = await newLocalBoard({ leases: { forwarder: 8000 } });
    const scratch = await newScratch();
    const held = await heldForwarderEnv(scratch);
    try {
      await board.grant(GRANTS);
      const posted = await publishedPost(board, 'to be read');
      const folder = boardFolder(board.folder);
      const { clock } = systemTiming;
      const anothers = await takeForwarderLease(folder, { holder: 'another', length: 60_000, pid: '1' }, { clock });
      const port = openLocalBoard(board.folder, timingOf({ forwarder: 8000 }, clock, { deadline: clock.now() + 3000 }), { running: commandPath('board'), env: envOver(board.envOf(), held.env) });
      await port.present(MemberId.parse(MEMBERS.critic));
      await anothers.release();
      const read = await port.markRead(BoardId.parse(posted.id), MemberId.parse(MEMBERS.critic));
      const starter = await starterStillLooks({ board, held, scratch });
      assert.deepEqual([read.recorded, starter.looks], [false, true], `${JSON.stringify(read)}: the read answered while its ask's starter still looked for the held forwarder: ${JSON.stringify(starter.observed)}`);
    } finally {
      await heldStartEnded(signal, held);
      await board.close();
    }
  });
});

describe('a command with a time limit on a board whose forwarder start is held', () => {
  for (const [what, { command, args, env = {}, input = async () => '', endedQuietly }] of Object.entries(TIMED_COMMANDS)) {
    test(`${what} ends by its time limit, its first operation not waiting out the start`, async () => {
      const board = await newLocalBoard({ leases: { forwarder: 8000 } });
      const scratch = await newScratch();
    const held = await heldForwarderEnv(scratch);
      let run;
      try {
        await board.grant(GRANTS);
        await board.allowForwarders();
        const given = await input(board);
        run = await startWatched(process.execPath, [commandPath(command), ...args], { env: envOver(board.envOf(), { ...held.env, ...env }), stdio: ['pipe', 'pipe', 'ignore'] });
        run.child.stdin.end(given);
        const [printed] = await once(run.child.stdout, 'data');
        const answer = JSON.parse(String(printed));
        const starter = await starterStillLooks({ board, held, scratch });
        assert.deepEqual([endedQuietly(answer), starter.looks], [true, true], `${JSON.stringify(answer)}: it answered while its first operation's starter still looked for the held forwarder: ${JSON.stringify(starter.observed)}`);
      } finally {
        run?.kill('SIGKILL');
        await held.close();
        await board.close();
      }
    });
  }
});
