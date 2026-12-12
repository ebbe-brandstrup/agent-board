import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runProcess } from './support/places/run-board.mjs';

const TIMED = fileURLToPath(new URL('../scripts/timed.mjs', import.meta.url));
const USAGE = 'usage: node scripts/timed.mjs <name> -- <shell command>';
const WALL_TIME_LINE = (name) => new RegExp(`^${name} gate wall time: \\d+\\.\\d\\d s$`);

const timed = (args) => runProcess(process.execPath, [TIMED, ...args], { env: process.env });
const linesOf = (output) => output.trimEnd().split('\n');

test("a timed gate exits with its command's status and ends its output with its wall time line", async () => {
  const run = await timed(['quick', '--', 'node -e "process.exit(3)"']);
  assert.equal(run.status, 3);
  assert.match(linesOf(run.stdout).at(-1), WALL_TIME_LINE('quick'));
});

test("a timed gate runs its command through the shell, so a chain runs to its end and the command's output comes before the line", async () => {
  const run = await timed(['full', '--', 'echo first && echo second']);
  assert.equal(run.status, 0);
  const lines = linesOf(run.stdout);
  assert.deepEqual(lines.slice(0, 2), ['first', 'second']);
  assert.match(lines.at(-1), WALL_TIME_LINE('full'));
  assert.equal(lines.length, 3);
});

test('a timed gate whose shell is ended by SIGTERM exits 143, as a shell reports it, after its wall time line', async () => {
  const run = await timed(['quick', '--', 'kill -TERM $$']);
  assert.equal(run.status, 143);
  assert.match(linesOf(run.stdout).at(-1), WALL_TIME_LINE('quick'));
});

for (const [given, args] of [
  ['no arguments', []],
  ['a name and no command', ['quick', '--']],
  ['more than one argument after --', ['quick', '--', 'node', '--test']],
  ['no -- before its command', ['quick', 'run', 'true']],
  ['an empty command', ['quick', '--', '']],
]) {
  test(`a timed gate given ${given} runs nothing, prints its usage on standard error and exits 2`, async () => {
    const run = await timed(args);
    assert.equal(run.status, 2);
    assert.equal(run.stdout, '');
    assert.equal(run.stderr.trimEnd(), USAGE);
  });
}
