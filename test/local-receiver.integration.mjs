import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { a4Read } from './contract/a4-read.mjs';
import { a5OneReceiver } from './contract/a5-one-receiver.mjs';
import { a6Rows } from './contract/a6-rows.mjs';
import { a17AgyStop } from './contract/a17-agy-stop.mjs';
import { a14Frame } from './contract/a14-frame.mjs';
import { a15Wakes } from './contract/a15-wakes.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { runCommand } from './run-board.mjs';

for (const contractCase of [a4Read, a5OneReceiver, a6Rows, a14Frame, a15Wakes, a17AgyStop]) contractCase(newLocalBoard);

test('the doors a harness runs answer a bad invocation with exit 1, never the 2 a harness reads as its own signal, and give the reason on standard error', async () => {
  for (const door of ['board-receive', 'board-read']) {
    const { status, stdout, stderr } = await runCommand(door, ['--as', 'run/critic', '--harness', 'claud'], process.env);
    assert.deepEqual([status, JSON.parse(stdout).refused], [1, 'bad-invocation'], door);
    assert.match(stderr, /there is no harness "claud"/, door);
  }
});
