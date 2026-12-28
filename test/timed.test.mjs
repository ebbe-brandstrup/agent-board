import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { gateFrom } from '../scripts/gate-arguments.mjs';
import { wallTimeLine } from '../scripts/wall-time.mjs';

test("a gate's wall time line names the gate and gives its seconds to the hundredth", () => {
  assert.equal(wallTimeLine('quick', 12345), 'quick gate wall time: 12.35 s');
});

test('a wall time under a second, or a whole number of seconds, still gives two decimals', () => {
  assert.equal(wallTimeLine('full', 4), 'full gate wall time: 0.00 s');
  assert.equal(wallTimeLine('full', 90000), 'full gate wall time: 90.00 s');
});

test('a wall time halfway between two hundredths rounds up, whatever its nearest binary fraction', () => {
  assert.equal(wallTimeLine('quick', 1005), 'quick gate wall time: 1.01 s');
});

test('a gate is its name and the one command after --', () => {
  assert.deepEqual(gateFrom(['quick', '--', 'echo first && echo second']), { name: 'quick', command: 'echo first && echo second' });
});

for (const [given, args] of [
  ['no arguments', []],
  ['a name and no command', ['quick', '--']],
  ['more than one argument after --', ['quick', '--', 'node', '--test']],
  ['no -- before its command', ['quick', 'run', 'true']],
  ['an empty command', ['quick', '--', '']],
]) {
  test(`${given} names no gate to run`, () => {
    assert.equal(gateFrom(args), undefined);
  });
}
