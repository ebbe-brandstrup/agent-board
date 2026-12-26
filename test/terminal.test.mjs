import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { terminalOn } from './support/values/terminal.mjs';

describe("a terminal of the test's own is made by tmux where it is found, and a case that needs one is left out elsewhere with the reason", () => {
  test('with tmux found, the terminal is made by it', () => {
    assert.deepEqual(terminalOn('/usr/bin/tmux'), { tmux: '/usr/bin/tmux' });
  });
  test('without tmux, the reason names tmux and the search path', () => {
    assert.deepEqual(terminalOn(undefined), { leftOut: "tmux, which makes a terminal of the test's own, is not on the search path" });
  });
});
