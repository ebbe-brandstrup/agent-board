import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { COMMANDS } from '../scripts/commands.mjs';
import { DOORS } from '../scripts/doors.mjs';
import { runCommand } from './support/places/run-board.mjs';

/** The package's commands that its harnesses' doors hold, but for `board`, which each holds for a forwarder to be started from. */
const RUN_BY_A_HARNESS = new Set(Object.values(DOORS).flatMap(({ commands }) => commands).filter((name) => name !== 'board'));

test("A33 every command the package ships prints its whole contract for --help, one a harness runs on standard error with nothing on its standard output", async () => {
  for (const name of COMMANDS) {
    const { status, stdout, stderr } = await runCommand(name, ['--help'], {});
    const [said, silent] = RUN_BY_A_HARNESS.has(name) ? [stderr, stdout] : [stdout, stderr];
    assert.deepEqual([status, silent], [0, ''], name);
    const { usage, does, prints, refuses } = JSON.parse(said);
    assert.deepEqual([usage.split(' ')[0], typeof does, typeof prints, typeof refuses], [name, 'string', 'string', 'object'], name);
  }
});
