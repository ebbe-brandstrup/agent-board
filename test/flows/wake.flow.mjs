import { describe, test, afterEach, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { commandPath, doorPath } from '../support/places/commands.mjs';
import { codexCalls } from '../support/places/codex-calls.mjs';
import { receiversWatching, startCodex } from '../support/places/codex-hooks.mjs';
import { flowBoards } from '../support/places/flow-boards.mjs';
import { scratchFolders } from '../support/places/scratch.mjs';
import { runProcess } from '../support/places/run-board.mjs';
import { frameShown } from '../support/values/frames.mjs';
import { harnessEvent, recordingOf } from '../support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
const TEXT = 'your turn';
/** The folder the shipped Codex hooks file names, which its reader replaces with where the board's door folder is. */
const FOLDER_TO_FILL_IN = '/path/to/agent-board/dist/codex-hooks';

/** The grants, with the builder's entry naming the operating-system user the flow runs as. */
const BUILDER_NAMES_ITS_USER = { members: { ...GRANTS.members, [builder]: { ...GRANTS.members[builder], user: userInfo().username } } };

/** What each board verifies a sender by whose entry names the user it runs as. */
const VERIFIED_BY = { local: 'os-user', NATS: 'credential' };

/** The message as a session is shown it on the board `kind`. */
const frameOf = (kind, posted) => frameShown(posted, { from: builder, text: TEXT, verifiedBy: VERIFIED_BY[kind] });

/** What a receiver prints of its outcome: nothing read, as no event carried a prompt, and the one message handed over. */
const handedOver = (id, ended) => ({ read: [], queued: [], refused: [], handedOver: [id], failed: [], ended });

const boards = flowBoards();
const newScratch = scratchFolders('board-wake-flow-');

for (const [kind, openBoard] of Object.entries(boards)) {
  describe(`A14 a wake hands a message over framed with its sender and what the ${kind} board verified it by`, () => {
    let board;
    let scratch;
    afterEach(() => board?.close());
    const opened = async () => {
      board = await openBoard();
      await board.grant(BUILDER_NAMES_ITS_USER);
      await board.start();
      scratch = await newScratch();
      return board;
    };
    const post = async (on) => (await on.run(['post', '--from', builder, '--to', critic, TEXT])).value;
    const receiving = (on, file, args, stdin) => runProcess(process.execPath, [file, '--as', critic, ...args], { env: on.envOf(critic), stdin });

    test('A6 claude: a receiver its SessionStart hook arms exits 2 with the message on standard error, which names the sender as board show does', async () => {
      const on = await opened();
      const receiver = receiving(on, commandPath('board-receive'), ['--harness', 'claude'], harnessEvent('claude', 'SessionStart'));
      const posted = await post(on);
      const { status, stdout, stderr } = await receiver;
      assert.deepEqual([status, JSON.parse(stdout), stderr], [2, handedOver(posted.id, 'handed-over'), frameOf(kind, posted)]);
      const shown = (await on.run(['show', posted.id, '--as', critic])).value;
      assert.equal(stderr, frameShown(posted, { from: builder, text: TEXT, verifiedBy: shown.verifiedBy }));
    });

    test("A6 pi: a receiver its extension starts at the session's start exits 0 with the message as the text of its outcome", async () => {
      const on = await opened();
      const receiver = receiving(on, commandPath('board-receive'), ['--harness', 'pi', '--session', 'a-pi-session', '--session-start', 'startup'], '');
      const posted = await post(on);
      const { status, stdout } = await receiver;
      assert.deepEqual([status, JSON.parse(stdout)], [0, { ...handedOver(posted.id, 'handed-over'), text: frameOf(kind, posted) }]);
    });

    test("A6 agy: the plugin's receiver, run as the agent runs it, exits 0 with the message alone on standard output", async () => {
      const on = await opened();
      const receiver = receiving(on, path.join(doorPath('agy'), 'board-receive.mjs'), ['--harness', 'agy', '--session', 'an-agy-conversation'], '');
      const posted = await post(on);
      const { status, stdout, stderr } = await receiver;
      assert.deepEqual([status, stdout, stderr], [0, frameOf(kind, posted), '']);
    });

    test("A6 codex: the hooks file's SessionStart hook ends once its receiver serves, and that receiver queues the message on the thread with codex queue, which exits 0, and ends with its Codex process", async ({ signal }) => {
      const on = await opened();
      const calls = codexCalls(scratch);
      const door = doorPath('codex');
      const codex = await startCodex({ env: calls.envOver({ ...on.envOf(critic), BOARD_MEMBER: critic }), cwd: door });
      try {
        const [{ command, timeout }] = JSON.parse(await readFile(path.join(door, 'hooks.json'), 'utf8')).hooks.SessionStart[0].hooks;
        const sessionStart = { command: command.replaceAll(FOLDER_TO_FILL_IN, door), timeout };
        const started = await codex.hook(sessionStart, harnessEvent('codex', 'SessionStart'));
        assert.deepEqual([started.status, started.stdout], [0, '']);
        const posted = await post(on);
        const queued = await eventually(signal, calls.calls, (list) => list.length > 0, 'the receiver runs codex queue');
        assert.deepEqual(queued.map(({ argv, status }) => [argv, status]), [[['queue', '--thread', recordingOf('codex', 'SessionStart').event.session_id, '--message', frameOf(kind, posted)], 0]]);
      } finally {
        await codex.kill();
      }
      await eventually(signal, () => receiversWatching(codex.pid), (left) => left.length === 0, 'the receiver ends with its Codex process');
    });
  });
}
