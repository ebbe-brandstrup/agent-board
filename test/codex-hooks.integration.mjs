import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chmod, readFile } from 'node:fs/promises';
import path from 'node:path';
import { codexCalls } from './support/places/codex-calls.mjs';
import { doorPath } from './support/places/commands.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { MemberId } from '../src/member-id.mjs';
import { receiversWatching, startCodex } from './support/places/codex-hooks.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { isStopped } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { harnessEvent, recordingOf } from './support/values/harness-events.mjs';
import { codexHooksInstalled } from './support/values/harness-setups.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The case Codex's flow does not arrange: a receiver whose hook Codex ends at the hook's timeout
 * while it arms. A stand-in Codex process runs the hooks file's SessionStart command as Codex runs
 * it, its timeout coming once the receiver is part way through arming, and a stand-in `codex`
 * command records what the receiver queues.
 */

const { critic } = MEMBERS;
const DOOR = doorPath('codex');
/** The hooks file as a user installs it, with the board's door folder filled in. */
const INSTALLED = JSON.parse(codexHooksInstalled(readFileSync(path.join(DOOR, 'hooks.json'), 'utf8'), DOOR)).hooks;

/** The command of the one hook the hooks file runs for `event`, with the board's folder filled in. */
function commandOf(event) {
  const hooks = (INSTALLED[event] ?? []).flatMap((entry) => entry.hooks);
  assert.equal(hooks.length, 1, `the hooks file runs one command for ${event}`);
  return hooks[0].command;
}

/** Loaded into a receiver's process, it stops the process once its first write of its member's record lands (`pause-in-record-write.mjs`). */
const PAUSED_IN_RECORD_WRITE = `--import=${new URL('./support/places/harness/pause-in-record-write.mjs', import.meta.url).href}`;

/** The process environment, less what would name a member or a board, with `env` over it. */
function hookEnv(env) {
  const { BOARD_MEMBER, BOARD_CONFIG, BOARD_STATE, ...rest } = process.env;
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

/** The receiver that watches the process `pid` and has stopped itself (`PAUSED_IN_RECORD_WRITE`), or undefined where there is none yet. */
async function stoppedReceiverWatching(pid) {
  for (const receiver of await receiversWatching(pid)) if (await isStopped(receiver)) return receiver;
  return undefined;
}

/** What `run` resolves to, `folder` closed to writes while it runs. */
async function withNoWritesIn(folder, run) {
  await chmod(folder, 0o555);
  try {
    return await run();
  } finally {
    await chmod(folder, 0o755);
  }
}

/** A folder of a case's own, removed with the file's run. */
const scratch = scratchFolders('board-codex-hooks-');

describe('the Codex hooks on a local board', () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test('a receiver whose hook Codex ends at its timeout while it arms, and that then cannot finish its arming, tells its session why with codex queue, as no hook is left to hear it', async ({ signal }) => {
    const calls = codexCalls(await scratch());
    const slow = await startCodex({ env: calls.envOver(hookEnv({ ...board.envOf(critic), BOARD_MEMBER: critic, NODE_OPTIONS: PAUSED_IN_RECORD_WRITE })), cwd: DOOR });
    const recordPlace = await memberRecordPlace(board, critic);
    try {
      const hook = slow.hook(commandOf('SessionStart'), harnessEvent('codex', 'SessionStart'));
      const receiver = await eventually(signal, () => stoppedReceiverWatching(slow.pid), (pid) => pid !== undefined, 'the receiver is part way through arming');
      slow.timeOut();
      assert.equal((await hook).signal, 'SIGKILL', 'Codex ended the hook at its timeout');
      assert.deepEqual(await receiversWatching(slow.pid), [receiver], 'the receiver outlives its hook');
      const told = await withNoWritesIn(recordPlace, () => {
        process.kill(receiver, 'SIGCONT');
        return eventually(signal, calls.calls, (list) => list.length > 0, 'the receiver tells its session');
      });
      assert.deepEqual(told.map(({ argv }) => argv.slice(0, 4)), [['queue', '--thread', recordingOf('codex', 'SessionStart').event.session_id, '--message']]);
      assert.match(told[0].argv[4], /failing with EACCES/);
    } finally {
      await slow.end();
    }
  });
});
