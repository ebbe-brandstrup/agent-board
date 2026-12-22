import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chmod, readFile } from 'node:fs/promises';
import path from 'node:path';
import { codexCalls } from './support/places/codex-calls.mjs';
import { doorPath } from './support/places/commands.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { MemberId } from '../src/member-id.mjs';
import { receiversWatching, resumeReceiversWatching, startCodex } from './support/places/codex-hooks.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { runProcess } from './support/places/run-board.mjs';
import { harnessEvent, recordingOf } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of the Codex hooks, `dist/codex-hooks/`: each case runs a hook as Codex runs it, the
 * command its `hooks.json` names with the board's folder filled in, through `sh -c` with a recorded
 * event on standard input. The cases run on the local board: they prove the door's translation,
 * which is the same on every board, while what each event means is the codex row's unit cases.
 */

const { critic } = MEMBERS;
const DOOR = doorPath('codex');
/** The folder the shipped hooks file names, which its reader replaces with where the board's door folder is. */
const FOLDER_TO_FILL_IN = '/path/to/agent-board/dist/codex-hooks';
const SHIPPED = JSON.parse(readFileSync(path.join(DOOR, 'hooks.json'), 'utf8')).hooks;

/** The one hook the hooks file runs for `event`, its command with the board's folder filled in and its timeout in seconds. */
function hookOf(event) {
  const hooks = (SHIPPED[event] ?? []).flatMap((entry) => entry.hooks);
  assert.equal(hooks.length, 1, `the hooks file runs one command for ${event}`);
  const [{ command, timeout }] = hooks;
  assert.ok(command.includes(FOLDER_TO_FILL_IN), `${event} names the folder its reader fills in`);
  return { command: command.replaceAll(FOLDER_TO_FILL_IN, DOOR), timeout };
}

/** One event for each door the hooks file runs: the receiver's, the read door's and the state door's. */
const ONE_EVENT_PER_DOOR = ['SessionStart', 'UserPromptSubmit', 'Stop'];

/** Loaded into a receiver's process, it stops the process once its first write of its member's record lands (`pause-in-record-write.mjs`). */
const PAUSED_IN_RECORD_WRITE = `--import=${new URL('./support/places/harness/pause-in-record-write.mjs', import.meta.url).href}`;

/** The process environment, less what would name a member or a board, with `env` over it. */
function hookEnv(env) {
  const { BOARD_MEMBER, BOARD_CONFIG, ...rest } = process.env;
  return { ...rest, ...env };
}

/**
 * The folder where the local board `board` keeps `member`'s record, whose versions a write moves on
 * by renaming inside it, so a case that closes it to writes leaves a write that has landed unable to
 * finish.
 */
async function memberRecordPlace(board, member) {
  const { folder } = JSON.parse(await readFile(board.envOf(member).BOARD_CONFIG, 'utf8'));
  return boardFolder(folder).memberRecord(MemberId.parse(member));
}

/** A folder of a case's own, removed with the file's run. */
const scratch = scratchFolders('board-codex-hooks-');

/** Runs the hook for `event` to its end, with no Codex process above it, fed the event's recording. */
const runHook = (event, env) => runProcess('/bin/sh', ['-c', hookOf(event).command], { env: hookEnv(env), stdin: harnessEvent('codex', event), cwd: DOOR });

test('the hooks file starts the receiver at SessionStart, reads the prompt at UserPromptSubmit, and runs the state door at every other event the codex row maps', () => {
  assert.deepEqual(Object.keys(SHIPPED).sort(), ['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit']);
  const commandOf = (event) => /\/(board-[a-z]+)\.mjs" --harness codex$/.exec(hookOf(event).command)?.[1];
  assert.deepEqual(Object.fromEntries(Object.keys(SHIPPED).map((event) => [event, commandOf(event)])), { SessionStart: 'board-receive', UserPromptSubmit: 'board-read', PreToolUse: 'board-state', PostToolUse: 'board-state', Stop: 'board-state' });
});

test("A27 without BOARD_MEMBER each door's hook touches no board, exits 0 and prints nothing, as Codex takes a hook's output", async () => {
  for (const event of ONE_EVENT_PER_DOOR) {
    const { status, stdout, stderr } = await runHook(event, { BOARD_CONFIG: '/nowhere/config.json' });
    assert.deepEqual([status, stdout, stderr], [0, '', ''], event);
  }
});

test('A27 with a board that refuses, each door\'s hook exits 1 with the reason on standard error, the receiver started apart included, which leaves telling its session to the hook that still reads it', async () => {
  const calls = codexCalls(await scratch());
  const codex = await startCodex({ env: calls.envOver(hookEnv({ BOARD_MEMBER: critic, BOARD_CONFIG: '/nowhere/config.json' })), cwd: DOOR });
  try {
    for (const event of ONE_EVENT_PER_DOOR) {
      const { status, stderr } = await codex.hook(hookOf(event), harnessEvent('codex', event));
      assert.deepEqual([status, stderr.includes('/nowhere/config.json')], [1, true], `${event}: ${stderr}`);
    }
    assert.deepEqual(await calls.calls(), [], 'no codex queue, as the hook relays the refusal itself');
  } finally {
    await codex.kill();
  }
});

describe('the Codex hooks on a local board', () => {
  let board;
  let codex;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    codex = await startCodex({ env: hookEnv({ ...board.envOf(critic), BOARD_MEMBER: critic }), cwd: DOOR });
  });
  afterEach(async ({ signal }) => {
    await codex.kill();
    await eventually(signal, () => receiversWatching(codex.pid), (left) => left.length === 0, 'every receiver of the ended Codex process ends');
    await board.close();
  });

  const stateOf = async () => (await board.run(['state', critic])).value;
  const hook = (event) => codex.hook(hookOf(event), harnessEvent('codex', event));

  test("the SessionStart hook ends, printing nothing, once the receiver it started apart from itself is armed for the event's thread, and that receiver ends with its Codex process, its member then offline", async ({ signal }) => {
    const started = await hook('SessionStart');
    assert.deepEqual([started.status, started.stdout, (await stateOf()).state], [0, '', 'listening']);
    assert.equal((await board.memberRecord(critic)).session, recordingOf('codex', 'SessionStart').event.session_id);
    assert.equal((await receiversWatching(codex.pid)).length, 1);
    await codex.kill();
    await eventually(signal, stateOf, ({ state }) => state === 'offline', "the receiver sees its Codex process's end");
  });

  test("A26 the read door's and the state door's hooks write what their recorded events mean, printing nothing: the prompt starts the turn and Stop ends it", async () => {
    await hook('SessionStart');
    const prompt = await hook('UserPromptSubmit');
    assert.deepEqual([prompt.status, prompt.stdout, (await stateOf()).state], [0, '', 'working']);
    const stopped = await hook('Stop');
    assert.deepEqual([stopped.status, stopped.stdout, (await stateOf()).state], [0, '', 'listening']);
  });

  test('a receiver whose hook Codex ends at its timeout while it arms, and that then cannot finish its arming, tells its session why with codex queue, as no hook is left to hear it', async ({ signal }) => {
    const calls = codexCalls(await scratch());
    const slow = await startCodex({ env: calls.envOver(hookEnv({ ...board.envOf(critic), BOARD_MEMBER: critic, NODE_OPTIONS: PAUSED_IN_RECORD_WRITE })), cwd: DOOR });
    const recordPlace = await memberRecordPlace(board, critic);
    try {
      const ended = await slow.hook({ ...hookOf('SessionStart'), timeout: 2 }, harnessEvent('codex', 'SessionStart'));
      assert.equal(ended.signal, 'SIGKILL', 'Codex ended the hook at its timeout');
      const [receiver] = await eventually(signal, () => receiversWatching(slow.pid), (left) => left.length === 1, 'the receiver outlives its hook');
      await chmod(recordPlace, 0o555);
      process.kill(receiver, 'SIGCONT');
      const told = await eventually(signal, calls.calls, (list) => list.length > 0, 'the receiver tells its session');
      assert.deepEqual(told.map(({ argv }) => argv.slice(0, 4)), [['queue', '--thread', recordingOf('codex', 'SessionStart').event.session_id, '--message']]);
      assert.match(told[0].argv[4], /failing with EACCES/);
    } finally {
      await chmod(recordPlace, 0o755);
      await resumeReceiversWatching(slow.pid);
      await slow.kill();
      await eventually(signal, () => receiversWatching(slow.pid), (left) => left.length === 0, 'the receiver ends');
    }
  });

});
