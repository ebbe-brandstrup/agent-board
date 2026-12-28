import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { ended, finish } from '../src/process-io.mjs';

/** A process's standard streams and exit status, keeping what each stream was given. */
function recordingProcess() {
  const writer = () => {
    const written = [];
    return { written, write: (chunk, then) => { written.push(String(chunk)); then?.(); return true; } };
  };
  return { stdout: writer(), stderr: writer(), exitCode: undefined };
}

test('finish prints an answer that has standard output text as that text alone, and any other answer as its JSON value on its own line', () => {
  const to = recordingProcess();
  finish({ exitCode: 0, value: { ended: 'handed-over' }, stdout: 'the text\n' }, to);
  finish({ exitCode: 0, value: { ended: 'timeout' } }, to);
  assert.deepEqual(to.stdout.written, ['the text\n', '{"ended":"timeout"}\n']);
});

test("finish writes an answer's standard error text to standard error alone, and sets the answer's exit status", () => {
  const to = recordingProcess();
  finish({ exitCode: 2, value: { ended: 'handed-over' }, stderr: 'the reason\n' }, to);
  assert.deepEqual([to.stdout.written, to.stderr.written, to.exitCode], [['{"ended":"handed-over"}\n'], ['the reason\n'], 2]);
});

/** What `ended` does with an answered command, in order. */
async function stepsOfEnding(outcome) {
  const steps = [];
  const to = { ...recordingProcess(), exit: () => { steps.push(`exits having written ${to.stdout.written.join('')}`); } };
  await ended({ exitCode: 3, value: { stopped: 'here' }, ...outcome }, { closeBoard: async ({ gaveUp }) => { steps.push(gaveUp ? 'lets go of a board it gave up on' : 'closes the board'); } }, to);
  return { steps, exitCode: to.exitCode };
}

test('a command that has answered exits once it has closed its board and written its answer, whatever it left waiting, and one that gave up on the board lets go of it as a board it gave up on', async () => {
  assert.deepEqual(await stepsOfEnding({}), { steps: ['closes the board', 'exits having written {"stopped":"here"}\n'], exitCode: 3 });
  assert.deepEqual(await stepsOfEnding({ gaveUp: true }), { steps: ['lets go of a board it gave up on', 'exits having written {"stopped":"here"}\n'], exitCode: 3 });
});
