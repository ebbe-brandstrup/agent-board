import { describe, test, beforeEach, afterEach, eventually, settles } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { startSupervised } from './run-board.mjs';
import { boundedClock } from './clock.mjs';
import { BoardId } from '../src/ids.mjs';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { timingOf } from '../src/timing.mjs';

const HOLDER = fileURLToPath(new URL('./local/writer-lock-holder.mjs', import.meta.url));
const critic = MemberId.parse(MEMBERS.critic);
/** Instants the event carries, taken from no clock. */
const AT_MS = 1_700_000_000_000;
const FAR_AHEAD_MS = 4_102_444_800_000;

describe("the local board's writer lock on a member's record", () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  test("a write waits while another of the member's processes holds the lock, and lands once that process is killed holding it", async ({ signal }) => {
    const holder = await startSupervised(process.execPath, [HOLDER, board.folder, MEMBERS.critic], { env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      let said = '';
      holder.supervisor.stdout.on('data', (chunk) => { said += chunk; });
      await eventually(signal, () => said, (text) => text.includes('held'), 'the other process holds the lock');

      const clock = boundedClock();
      const port = openLocalBoard(board.folder, timingOf(undefined, clock));
      let landed = false;
      const receiver = BoardId.parse('01JF0000000000000000000000');
      await port.armReceiver(critic, receiver);
      const writing = port.recordBaseline(critic, { kind: 'waiter-armed', session: SessionId.parse('the-session'), at: AT_MS, waiter: receiver, until: FAR_AHEAD_MS })
        .then((written) => { landed = true; return written; });
      await eventually(signal, () => clock.slept.length > 0 || landed, Boolean, 'the write waits for the lock, or lands');
      assert.equal(landed, false, 'the write landed while another process held the lock');
      assert.equal(await port.memberRecord(critic), undefined);

      holder.kill('SIGKILL');
      await holder.exited;
      const written = await settles(signal, writing, 'the write lands once the holder is gone');
      assert.deepEqual(await port.memberRecord(critic), written);
    } finally {
      await holder.stop();
    }
  });
});
