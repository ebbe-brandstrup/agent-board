import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { doorPath } from './support/places/commands.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { allInTurn, startWatched } from './support/places/run-board.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The case Claude Code's flow cannot arrange: a Claude Code process killed while the wrapper shell
 * between it and its receiver lives. The harness flows run on macOS, and Linux's `/bin/sh` is the
 * one that keeps a shell above the command a hook runs, so a stand-in process holds that shell above
 * the plugin's receiver hook, and the case runs it on the local board as Claude Code runs it.
 */

const { critic } = MEMBERS;
const PLUGIN = doorPath('claude');
const HOOKS = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks;
/** How Claude Code names an interactive session to its hooks. */
const INTERACTIVE = { CLAUDE_CODE_ENTRYPOINT: 'cli' };

/** The one command the plugin runs for `event`. */
function hookOf(event) {
  const hooks = (HOOKS[event] ?? []).flatMap((entry) => entry.hooks);
  assert.equal(hooks.length, 1, `the plugin runs one command for ${event}`);
  return hooks[0];
}

/** The process environment, less what would name a member or a board, with `env` over it and the plugin's folder set as Claude Code sets it. */
function hookEnv(env) {
  const { BOARD_MEMBER, BOARD_CONFIG, BOARD_STATE, CLAUDE_CODE_ENTRYPOINT, ...rest } = process.env;
  return { ...rest, ...env, CLAUDE_PLUGIN_ROOT: PLUGIN };
}

/**
 * A stand-in Claude Code process: it runs the command it is given as Linux's `/bin/sh` runs a hook,
 * under a shell that stays as the command's parent, in a process group of its own, feeds it standard
 * input, prints the shell's process id and goes on running.
 */
const HARNESS_ABOVE_A_WRAPPER = `const shell = require('node:child_process').spawn('/bin/sh', ['-c', process.argv[1] + '; :'], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
shell.stdin.end(process.argv[2]);
console.log(shell.pid);
setInterval(() => {}, 60_000);`;

describe('the Claude Code plugin on a local board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  const env = () => ({ ...board.envOf(critic), ...INTERACTIVE, BOARD_MEMBER: critic });
  const stateOf = async () => (await board.run(['state', critic])).value;

  test("P-STATE a receiver whose Claude Code process is killed while the wrapper shell between them lives records the process's end, so its member reads offline", async ({ signal }) => {
    const harness = await startWatched(process.execPath, ['-e', HARNESS_ABOVE_A_WRAPPER, hookOf('SessionStart').command, harnessEvent('claude', 'SessionStart')], { env: hookEnv(env()), stdio: ['ignore', 'pipe', 'ignore'], cwd: PLUGIN });
    const [wrapper] = await once(harness.child.stdout, 'data');
    try {
      await eventually(signal, stateOf, ({ state }) => state === 'listening', "the session's receiver arms");
      harness.kill('SIGKILL');
      const record = await eventually(signal, () => board.memberRecord(critic), (held) => held.waiterEnded !== undefined || held.ended !== undefined, "the receiver sees its harness process's end");
      assert.deepEqual([record.ended !== undefined, (await stateOf()).state], [true, 'offline']);
    } finally {
      await allInTurn([() => harness.kill('SIGKILL'), () => killGroupIfStill(Number(String(wrapper).trim()))]);
    }
  });
});

/** Kills the process group `leader` leads, where any of it still runs. */
function killGroupIfStill(leader) {
  try {
    process.kill(-leader, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}
