import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { doorPath } from './support/places/commands.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { endWithItsDescendants, runProcess, startWatched } from './support/places/run-board.mjs';
import { harnessEvent, recordingOf } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of the Claude Code plugin, `dist/claude-plugin/`: each case runs a hook as Claude
 * Code runs it, the command its `hooks.json` names, through `sh -c` with `CLAUDE_PLUGIN_ROOT` set and
 * a recorded event on standard input. The cases run on the local board: they prove the plugin's
 * translation, which is the same on every board, while what each event means is the claude row's
 * unit cases, and how a record is written is the board port suite's.
 */

const { critic } = MEMBERS;
const PLUGIN = doorPath('claude');
const HOOKS = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks;
/** How Claude Code names an interactive session and its print mode (`claude -p`) to its hooks. */
const INTERACTIVE = { CLAUDE_CODE_ENTRYPOINT: 'cli' };
const PRINT_MODE = { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };

/** The one command the plugin runs for `event`, and whether Claude Code runs it in the background. */
function hookOf(event) {
  const hooks = (HOOKS[event] ?? []).flatMap((entry) => entry.hooks);
  assert.equal(hooks.length, 1, `the plugin runs one command for ${event}`);
  return hooks[0];
}

/** The process environment, less what would name a member or a board, with `env` over it and the plugin's folder set as Claude Code sets it. */
function hookEnv(env) {
  const { BOARD_MEMBER, BOARD_CONFIG, CLAUDE_CODE_ENTRYPOINT, ...rest } = process.env;
  return { ...rest, ...env, CLAUDE_PLUGIN_ROOT: PLUGIN };
}

/** Runs the plugin's hook for `event` to its end, as Claude Code runs it, fed `input`, by default the event's recording. */
const runHook = (event, env, input = harnessEvent('claude', event)) => runProcess('/bin/sh', ['-c', hookOf(event).command], { env: hookEnv(env), stdin: input, cwd: PLUGIN });

/**
 * A stand-in Claude Code process: it runs the command it is given as Linux's `/bin/sh` runs a hook,
 * under a shell that stays as the command's parent, in a process group of its own, feeds it standard
 * input, prints the shell's process id and goes on running.
 */
const HARNESS_ABOVE_A_WRAPPER = `const shell = require('node:child_process').spawn('/bin/sh', ['-c', process.argv[1] + '; :'], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
shell.stdin.end(process.argv[2]);
console.log(shell.pid);
setInterval(() => {}, 60_000);`;

/** What Claude Code reads from a hook's standard output: nothing, or a JSON object, whose keys it does not know it ignores. */
const isWhatClaudeReads = (stdout) => stdout === '' || JSON.parse(stdout)?.constructor === Object;

test("the plugin runs the receiver in the background at SessionStart and UserPromptSubmit, and the state door, in the foreground, at every other event the claude row maps and at its harness's end", () => {
  assert.deepEqual(Object.keys(HOOKS).sort(), ['PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'StopFailure', 'UserPromptSubmit']);
  for (const event of ['SessionStart', 'UserPromptSubmit']) assert.deepEqual([/board-receive\.mjs/.test(hookOf(event).command), hookOf(event).asyncRewake], [true, true], event);
  for (const event of ['PreToolUse', 'PostToolUse', 'Stop', 'StopFailure', 'SessionEnd']) assert.deepEqual([/board-state\.mjs/.test(hookOf(event).command), hookOf(event).asyncRewake], [true, undefined], event);
});

test('A27 without BOARD_MEMBER each of the plugin\'s hooks touches no board, exits 0 and answers an object Claude Code reads, saying the session is not on the board', async () => {
  for (const event of Object.keys(HOOKS)) {
    const { status, stdout, stderr } = await runHook(event, { ...INTERACTIVE, BOARD_CONFIG: '/nowhere/config.json' });
    assert.deepEqual([status, stderr, JSON.parse(stdout).onBoard], [0, '', false], event);
  }
});

test('A27 with a board that refuses, each of the plugin\'s hooks exits 1, never the 2 Claude Code takes as blocking, with an object it reads on standard output and the reason on standard error', async () => {
  for (const event of Object.keys(HOOKS)) {
    const { status, stdout, stderr } = await runHook(event, { ...INTERACTIVE, BOARD_MEMBER: critic, BOARD_CONFIG: '/nowhere/config.json' });
    assert.deepEqual([status, isWhatClaudeReads(stdout), stderr.includes('/nowhere/config.json')], [1, true, true], `${event}: ${stderr}`);
  }
});

describe('the Claude Code plugin on a local board', () => {
  let board;
  const receivers = [];
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(async () => {
    for (const receiver of receivers.splice(0)) await endWithItsDescendants(receiver);
    await board.close();
  });

  const env = (mode = INTERACTIVE) => ({ ...board.envOf(critic), ...mode, BOARD_MEMBER: critic });
  const stateOf = async () => (await board.run(['state', critic])).value;
  /** Starts the plugin's receiver hook for `event` as Claude Code starts it in the background; it runs until the case ends it. */
  const startReceiverHook = async (event) => {
    const receiver = await startWatched('/bin/sh', ['-c', hookOf(event).command], { env: hookEnv(env()), stdio: ['pipe', 'ignore', 'ignore'], cwd: PLUGIN });
    receivers.push(receiver);
    receiver.child.stdin.end(harnessEvent('claude', event));
    return receiver;
  };

  test("in an interactive session the plugin's SessionStart hook arms the member's receiver for the event's session, and in print mode it arms none and ends at once", async ({ signal }) => {
    const printed = await runHook('SessionStart', env(PRINT_MODE));
    assert.deepEqual([printed.status, JSON.parse(printed.stdout).ended, (await stateOf()).state], [0, 'not-armed', 'deaf']);
    await startReceiverHook('SessionStart');
    await eventually(signal, stateOf, ({ state }) => state === 'listening', "the interactive session's receiver arms");
    assert.equal((await board.memberRecord(critic)).session, recordingOf('claude', 'SessionStart').event.session_id);
  });

  test('A26 each recorded event the claude row maps writes its meaning through the plugin: the prompt starts the turn, each tool event keeps it and a busy wake\'s prompt within it keeps its start, and Stop ends it', async ({ signal }) => {
    const armedReceiver = async () => (await board.memberRecord(critic))?.waiter;
    await startReceiverHook('UserPromptSubmit');
    const { since } = await eventually(signal, stateOf, ({ state }) => state === 'working', "the prompt's turn is recorded");
    const first = await eventually(signal, armedReceiver, (receiver) => receiver !== undefined, "the prompt's receiver arms");
    for (const event of ['PreToolUse', 'PostToolUse']) {
      const { status, stdout } = await runHook(event, env());
      assert.deepEqual([status, JSON.parse(stdout).state, JSON.parse(stdout).since], [0, 'working', since], event);
    }
    await startReceiverHook('UserPromptSubmit');
    await eventually(signal, armedReceiver, (receiver) => receiver !== first, "the busy wake's prompt arms the next receiver, once its turn event is recorded");
    const within = await stateOf();
    assert.deepEqual([within.state, within.since], ['working', since], 'a prompt within the turn keeps its start');
    const stopped = await runHook('Stop', env());
    assert.deepEqual([stopped.status, JSON.parse(stopped.stdout).state], [0, 'listening']);
  });

  test("P-STATE the plugin's SessionEnd hook records the end of the session's Claude Code process, so its member reads offline, its end held in the record, and a SessionEnd for /clear, after which the process goes on, records none", async ({ signal }) => {
    await startReceiverHook('SessionStart');
    await eventually(signal, stateOf, ({ state }) => state === 'listening', "the session's receiver arms");
    const session = recordingOf('claude', 'SessionStart').event.session_id;
    const cleared = await runProcess('/bin/sh', ['-c', hookOf('SessionEnd').command], { env: hookEnv(env()), stdin: harnessEvent('claude', 'SessionEnd-clear', { session_id: session }), cwd: PLUGIN });
    assert.deepEqual([cleared.status, JSON.parse(cleared.stdout).state, (await board.memberRecord(critic)).ended], [0, 'listening', undefined]);
    const ended = await runHook('SessionEnd', env());
    assert.deepEqual([ended.status, JSON.parse(ended.stdout).state], [0, 'offline']);
    assert.notEqual((await board.memberRecord(critic)).ended, undefined);
  });

  test("P-STATE a receiver whose wrapper shell is killed while its Claude Code process lives stops and records its waiter ended, so its member reads deaf, never offline", async ({ signal }) => {
    const wrapped = `${hookOf('SessionStart').command}; :`;
    const shell = await startWatched('/bin/sh', ['-c', wrapped], { env: hookEnv(env()), stdio: ['pipe', 'ignore', 'ignore'], cwd: PLUGIN });
    receivers.push(shell);
    shell.child.stdin.end(harnessEvent('claude', 'SessionStart'));
    await eventually(signal, stateOf, ({ state }) => state === 'listening', "the session's receiver arms");
    shell.kill('SIGKILL');
    const record = await eventually(signal, () => board.memberRecord(critic), (held) => held.waiterEnded !== undefined, 'the receiver ends');
    assert.deepEqual([record.ended, (await stateOf()).state], [undefined, 'deaf']);
  });

  test("P-STATE a receiver whose Claude Code process is killed while the wrapper shell between them lives records the process's end, so its member reads offline", async ({ signal }) => {
    const harness = await startWatched(process.execPath, ['-e', HARNESS_ABOVE_A_WRAPPER, hookOf('SessionStart').command, harnessEvent('claude', 'SessionStart')], { env: hookEnv(env()), stdio: ['ignore', 'pipe', 'ignore'], cwd: PLUGIN });
    const [wrapper] = await once(harness.child.stdout, 'data');
    try {
      await eventually(signal, stateOf, ({ state }) => state === 'listening', "the session's receiver arms");
      harness.kill('SIGKILL');
      const record = await eventually(signal, () => board.memberRecord(critic), (held) => held.waiterEnded !== undefined || held.ended !== undefined, "the receiver sees its harness process's end");
      assert.deepEqual([record.ended !== undefined, (await stateOf()).state], [true, 'offline']);
    } finally {
      harness.kill('SIGKILL');
      killGroupIfStill(Number(String(wrapper).trim()));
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
