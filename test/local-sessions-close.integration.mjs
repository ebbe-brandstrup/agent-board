import { eventually, test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { newLocalBoard } from './local/board-factory.mjs';
import { isRunning, isStopped, signalledIfStill } from './run-board.mjs';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { sessionsOn } from './contract/sessions.mjs';

const { builder, critic } = MEMBERS;

test("closing a case's sessions leaves none of the processes they started running: a hook's receiver that cannot end by itself, and a hand-over that never ends", async ({ signal }) => {
  const board = await newLocalBoard();
  const left = [];
  let sessions;
  let closed = false;
  try {
    await board.grant(GRANTS);
    await board.start();
    sessions = await sessionsOn(board, signal);
    const stoppedForGood = sessions.claude(critic, { stoppedBeforeStart: true });
    const [receiver] = await eventually(signal, stoppedForGood.processes, (processes) => processes.length > 0, 'the hook records the receiver it started');
    await eventually(signal, () => isStopped(receiver.pid), Boolean, 'the receiver stops itself before it starts, so it cannot end with its session');
    sessions.receiver(critic, 'codex', ['--session', 'hanging'], { STAND_IN_CODEX_HANG: '1' });
    await board.run(['post', '--from', builder, '--to', critic, 'for a hand-over that never ends']);
    const [handOver] = await eventually(signal, sessions.codexCalls, (calls) => calls.length > 0, 'the receiver hands the message to codex, which never ends');
    left.push(receiver, handOver);
    for (const { pid } of left) assert.equal(await isRunning(pid), true, `process ${pid} runs before the close`);
    closed = true;
    await sessions.close();
    assert.deepEqual(await Promise.all(left.map(async ({ pid }) => [pid, await isRunning(pid)])), left.map(({ pid }) => [pid, false]));
  } finally {
    if (sessions !== undefined && !closed) await sessions.close();
    for (const started of left) await signalledIfStill(started, 'SIGKILL');
    await board.close();
  }
});
