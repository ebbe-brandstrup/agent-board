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

/** What `ended` does with an answered command, in order, where the process was asked to stop or was not. */
async function stepsOfEnding({ stopAsked }) {
  const steps = [];
  const to = { ...recordingProcess(), exit: () => { steps.push(`exits having written ${to.stdout.written.join('')}`); } };
  await ended({ exitCode: 0, value: { stopped: 'here' } }, { closeBoard: async () => { steps.push('closes the board'); }, stopAsked: () => stopAsked }, to);
  return { steps, exitCode: to.exitCode };
}

test('a command asked to stop exits once it has closed its board and written its answer, whatever it left waiting, and one not asked ends by itself', async () => {
  assert.deepEqual(await stepsOfEnding({ stopAsked: true }), { steps: ['closes the board', 'exits having written {"stopped":"here"}\n'], exitCode: 0 });
  assert.deepEqual(await stepsOfEnding({ stopAsked: false }), { steps: ['closes the board'], exitCode: 0 });
});
