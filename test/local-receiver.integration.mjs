import { afterEach, beforeEach, describe, eventually, test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { a4Read } from './contract/a4-read.mjs';
import { a5OneReceiver } from './contract/a5-one-receiver.mjs';
import { a6Rows } from './contract/a6-rows.mjs';
import { a17AgyStop } from './contract/a17-agy-stop.mjs';
import { a14Frame } from './contract/a14-frame.mjs';
import { a15Wakes } from './contract/a15-wakes.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { isStopped, runCommand, signalled } from './run-board.mjs';
import { MEMBERS } from './contract/members.mjs';
import { sessionsForEachTest } from './contract/sessions.mjs';

for (const contractCase of [a4Read, a5OneReceiver, a6Rows, a14Frame, a15Wakes, a17AgyStop]) contractCase(newLocalBoard);

test('the doors a harness runs answer a bad invocation with exit 1, never the 2 a harness reads as its own signal, and give the reason on standard error', async () => {
  for (const door of ['board-receive', 'board-read']) {
    const { status, stdout, stderr } = await runCommand(door, ['--as', 'run/critic', '--harness', 'claud'], process.env);
    assert.deepEqual([status, JSON.parse(stdout).refused], [1, 'bad-invocation'], door);
    assert.match(stderr, /there is no harness "claud"/, door);
  }
});

describe("a receiver stopped part way through its write of its member's record", () => {
  const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newLocalBoard);
  const { builder, critic } = MEMBERS;

  for (const [which, recordedBefore] of [['the first version of the record', async () => {}], ['a later version of the record', () => board().run(['heartbeat', '--as', critic])]]) test(`stopped as ${which} lands, it holds back no newer receiver of its member: the newer one arms and hands the next message over while it stays stopped`, async () => {
    await recordedBefore();
    const stopped = sessions().claude(critic, { pausedInRecordWrite: true });
    const { pid } = await stopped.event('receiver-started');
    try {
      await eventually(signal(), () => isStopped(pid), Boolean, 'the first receiver stops once its arming lands in the record');
      const newer = sessions().claude(critic);
      const posted = (await board().run(['post', '--from', builder, '--to', critic, 'while the first receiver is stopped'])).value;
      const handedOver = await newer.event('receiver-ended');
      assert.deepEqual([handedOver.status, handedOver.value.handedOver], [2, [posted.id]]);
      assert.ok(await isStopped(pid), 'the first receiver was still stopped when the newer one handed the message over');
      signalled(pid, 'SIGCONT');
      const retired = await stopped.event('receiver-ended');
      assert.deepEqual([retired.value.ended, retired.value.handedOver], ['newer-receiver', []]);
    } finally {
      signalled(pid, 'SIGCONT');
    }
  });
});
