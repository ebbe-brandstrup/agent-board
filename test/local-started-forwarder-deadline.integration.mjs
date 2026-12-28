import { describe, eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { boardFolder } from '../src/local/board-folder.mjs';
import { takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { MemberId } from '../src/member-id.mjs';
import { timingOf } from '../src/timing.mjs';
import { steppedClock } from './support/values/clock.mjs';
import { envOver } from './support/values/command-env.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { LAPSES_ONLY_WHEN_TOLD } from './support/places/case-boards.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { heldForwarderEnv } from './support/places/local/held-forwarder.mjs';
import { firstLine, theOneForwarder } from './support/places/local/started-forwarder-cases.mjs';
import { commandPath } from './support/places/commands.mjs';
import { allInTurn, startWatched } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-started-deadline-');

/** A command's time limit, on a clock the case steps: less than the forwarder lease a start is waited for. */
const TIME_LIMIT_MS = 1000;

/** Each command with a time limit, and what it prints once that has passed with no message. */
const TIMED_COMMANDS = {
  'a listen': { command: 'board', args: ['listen', '--as', MEMBERS.critic, '--timeout', '2000'], endedQuietly: (answer) => answer.none === true },
  'a receiver': { command: 'board-receive', args: ['--as', MEMBERS.critic, '--harness', 'agy', '--timeout', '2000'], env: { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({ conversationId: 'a-session' }) }, endedQuietly: (answer) => answer.ended === 'timeout' },
};

describe('a command with a time limit on a board whose forwarder start is held', () => {
  for (const [what, { command, args, env = {}, endedQuietly }] of Object.entries(TIMED_COMMANDS)) {
    test(`${what} answers by its time limit and exits, neither waiting out the start its first operation asked for`, async ({ signal }) => {
      const board = await newLocalBoard({ leases: LAPSES_ONLY_WHEN_TOLD });
      const held = await heldForwarderEnv(await newScratch());
      let run;
      try {
        await board.grant(GRANTS);
        await board.allowForwarders();
        run = await startWatched(process.execPath, [commandPath(command), ...args], { env: envOver(board.envOf(), { ...held.env, ...env }), stdio: ['ignore', 'pipe', 'ignore'] });
        const answer = await settles(signal, firstLine(run.child.stdout), 'it answers, though the start it asked for ends only with the case');
        assert.ok(endedQuietly(JSON.parse(answer)), answer);
        const [status] = await settles(signal, run.exited, 'it exits, though the start it asked for ends only with the case');
        assert.equal(status, 0);
      } finally {
        await allInTurn([() => run?.kill('SIGKILL'), held.close, board.close]);
      }
    });
  }
});

test("a post is answered queued at its command's deadline, while the start its own ask made is still held", async ({ signal }) => {
  const board = await newLocalBoard();
  const held = await heldForwarderEnv(await newScratch());
  try {
    await board.grant(GRANTS);
    await board.allowForwarders();
    const clock = steppedClock();
    const timing = timingOf(undefined, clock, { deadline: clock.now() + TIME_LIMIT_MS });
    const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
    const { port } = openLocalBoard(board.folder, timing, { running: commandPath('board'), env: envOver(board.envOf(), held.env) });
    const anothers = await takeForwarderLease(boardFolder(board.folder), { holder: 'another', length: timing.leases.forwarder, pid: '1' }, { clock });
    await settles(signal, port.present(critic), 'the board opens, asking for no forwarder of its own, as another serves it');
    await anothers.release();
    const posting = port.post({ from: builder, to: critic, text: 'to be decided later' });
    posting.catch(() => {});
    await eventually(signal, held.pid, (pid) => pid !== undefined, "the post's own ask starts a forwarder");
    clock.advance(TIME_LIMIT_MS);
    assert.equal((await settles(signal, posting, 'the post is answered at the deadline')).queued, 'time-limit');
  } finally {
    await allInTurn([held.close, board.close]);
  }
});

test('a listen whose time limit has passed before a forwarder could serve leaves one that serves the board', async ({ signal }) => {
  const board = await newLocalBoard({ leases: LAPSES_ONLY_WHEN_TOLD });
  try {
    await board.grant(GRANTS);
    await board.allowForwarders();
    const { status, value } = await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '0']);
    assert.deepEqual([status, value], [0, { none: true }]);
    await theOneForwarder(signal, board);
  } finally {
    await board.close();
  }
});
