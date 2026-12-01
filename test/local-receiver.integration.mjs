import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { a4Read } from './contract/a4-read.mjs';
import { a5OneReceiver } from './contract/a5-one-receiver.mjs';
import { a6Rows } from './contract/a6-rows.mjs';
import { a14Frame } from './contract/a14-frame.mjs';
import { a15Wakes } from './contract/a15-wakes.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { commandPath } from './commands.mjs';

for (const contractCase of [a4Read, a5OneReceiver, a6Rows, a14Frame, a15Wakes]) contractCase(newLocalBoard);

test('the doors a harness runs answer a bad invocation with exit 1, never the 2 a harness reads as its own signal, and give the reason on standard error', { timeout: 30_000 }, async () => {
  for (const door of ['board-receive', 'board-read']) {
    const child = spawn(process.execPath, [commandPath(door), '--as', 'run/critic', '--harness', 'claud'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr.on('data', (chunk) => { output.stderr += chunk; });
    const [status] = await once(child, 'close');
    assert.deepEqual([status, JSON.parse(output.stdout).refused], [1, 'bad-invocation'], door);
    assert.match(output.stderr, /there is no harness "claud"/, door);
  }
});
