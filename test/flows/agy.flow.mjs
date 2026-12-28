import { describe, before, after, afterEach, casesInOrder, test as standaloneTest, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newLocalBoard } from '../support/places/local/board-factory.mjs';
import { scratchFolders } from '../support/places/scratch.mjs';
import { allInTurn, isRunning } from '../support/places/run-board.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';
import { runCommand } from '../support/values/scripted-model/script.mjs';
import { installedHarness, startRealHarness } from '../support/places/real-harness/real-harness.mjs';
import { harnessFlow } from '../support/places/real-harness/harness-flow.mjs';
import { whatStood } from '../support/places/real-harness/what-stood.mjs';

harnessFlow('agy');

const { builder, critic } = MEMBERS;
const installed = installedHarness('agy');
const newScratch = scratchFolders('board-agy-parity-');

/** What the plugin keeps of what it told the agent of the conversation `session`, in the conversation's own folder. */
const toldIn = async (harness, session) =>
  JSON.parse(await readFile(path.join(harness.folders.home, '.gemini', 'antigravity-cli', 'brain', session, 'scratch', 'agent-board-send-back.json'), 'utf8'));

describe('agy parity: launch reachability (A22), resume reachability (A23) and /new supersession (A25)', { skip: installed.leftOut }, () => {
  let board;
  let harness;
  let window;
  let session;
  let launchRunKey;

  before(async () => {
    board = await newLocalBoard({ leases: { undeliverable: 2000 } });
    await board.grant(GRANTS);
    await board.start();
    const root = await newScratch();
    harness = await startRealHarness('agy', { program: installed.program, root, member: critic, boardEnvironment: board.envOf(), boardFolder: board.folder });
  });
  after(() => allInTurn([() => harness?.close(), () => board?.close(), () => harness?.nothingLeftRunning()]));
  const test = casesInOrder();
  afterEach(async (context) => {
    if (context.passed) return;
    for (const line of await whatStood({ board, member: critic, harness, window })) context.diagnostic(line);
  });

  const post = async (text) => (await board.run(['post', '--from', builder, '--to', critic, text])).value;
  const factsOf = async ({ id }) => (await board.run(['facts', id, '--as', builder])).value;
  const stateNow = async () => (await board.run(['state', critic])).value.state;
  const sessionNow = async () => (await board.memberRecord(critic))?.session;
  const becomes = (signal, state) => eventually(signal, stateNow, (now) => now === state, `${critic} is ${state}`);
  const noReceiverLeft = (signal) => eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 0, 'no receiver runs once the harness has ended');

  test('A22 launching agy with -i has its agent told to start its receiver as the session starts, and a post is handed once and answered', async ({ signal }) => {
    window = await harness.start(['-i', 'hello'], { firstPrompt: null });
    await becomes(signal, 'listening');
    session = await sessionNow();
    assert.ok(session, 'the member record names the session');
    await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs for the session');
    const { startTold } = await toldIn(harness, session);
    assert.equal(startTold?.trigger, 'session-start');
    launchRunKey = startTold.runKey;

    const posted = await post('a22 launch wake');
    const facts = await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.ok(facts.read !== undefined && facts.read <= facts.answered);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once');
    await becomes(signal, 'listening');
  });

  test('A23 resuming agy with --conversation has its agent told to start its receiver before the first model call, and a post is handed once under the same conversation id', async ({ signal }) => {
    await harness.exit(window);
    await becomes(signal, 'offline');
    await noReceiverLeft(signal);

    window = await harness.resume(session);
    await becomes(signal, 'listening');
    assert.equal(await sessionNow(), session, 'resumed under the same conversation id');
    const { startTold } = await toldIn(harness, session);
    assert.notEqual(startTold.runKey, launchRunKey, 'the agent was told again, for the new process');
    assert.equal(startTold.trigger, 'first-model-call');

    const posted = await post('a23 resume wake');
    await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once after resume');
    assert.equal(await sessionNow(), session);
    await becomes(signal, 'listening');
  });

  test("A25 /new in a live agy process ends the old conversation's receiver with no message sent, and the old conversation, whose agent hears of that end, starts none again; the new conversation's receiver serves, and a post is handed once to it", async ({ signal }) => {
    await becomes(signal, 'listening');
    const [oldPid] = await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs before /new');
    const oldSession = await sessionNow();

    await window.type('before-new-marker');
    await eventually(signal, () => window.screen(), (shown) => shown.includes('before-new-marker'), 'marker prompt appears in pane before /new');
    await becomes(signal, 'listening');
    const toldBefore = await toldIn(harness, oldSession);
    const answeredBefore = harness.model.turns.length;
    const askedInTheOld = () => harness.model.turns.slice(answeredBefore).filter(({ text }) => text.includes(oldSession));

    await window.type('/new');
    await eventually(signal, () => window.screen(), (shown) => !shown.includes('before-new-marker'), 'agy clears the old conversation pane after /new');
    await window.type('hello in new conversation');

    await eventually(signal, () => isRunning(oldPid), (running) => !running, `old receiver ${oldPid} exits on its own after /new`);
    const newSession = await eventually(signal, sessionNow, (now) => now !== undefined && now !== oldSession, 'member record switches to the new conversation');
    await eventually(signal, askedInTheOld, (turns) => turns.length > 0, "the old conversation's agent is asked about its receiver's end");
    await becomes(signal, 'listening');
    const receivers = await eventually(signal, () => harness.receivers(), (pids) => pids.length === 1 && pids[0] !== oldPid, 'a new receiver runs for the new conversation');
    assert.notEqual(receivers[0], oldPid);

    const posted = await post('a25 after new');
    await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once to the new conversation');
    await becomes(signal, 'listening');
    assert.equal(await sessionNow(), newSession);
    assert.deepEqual(askedInTheOld().map(({ decision }) => decision), [{ text: 'OK' }], 'the old conversation was asked about the end of its receiver alone, and started none');
    assert.deepEqual(await toldIn(harness, oldSession), toldBefore, 'nothing told the old conversation to start a receiver');
  });
});

describe('agy parity: permission rules from board agy-recipe (A24)', { skip: installed.leftOut }, () => {
  let board;
  let harness;
  let root;
  let window;

  before(async () => {
    board = await newLocalBoard({ leases: { undeliverable: 2000 } });
    await board.grant(GRANTS);
    await board.start();
    root = await newScratch();
    harness = await startRealHarness('agy', { program: installed.program, root, member: critic, boardEnvironment: board.envOf(), boardFolder: board.folder });
    // Overwrite settings.json so NO extra permissions.allow exist for board or board-receive.
    const settingsFile = path.join(harness.folders.home, '.gemini', 'antigravity-cli', 'settings.json');
    await writeFile(settingsFile, JSON.stringify({ modelProvider: 'gemini', trustedWorkspaces: [harness.folders.workspace] }));
  });
  after(() => allInTurn([() => harness?.close(), () => board?.close(), () => harness?.nothingLeftRunning()]));
  afterEach(async (context) => {
    if (context.passed) return;
    for (const line of await whatStood({ board, member: critic, harness, window })) context.diagnostic(line);
  });

  standaloneTest('A24 --settings from board agy-recipe allows receiver and quoted board post without approval, and prompts on all 6 unquoted shell operators', async ({ signal }) => {
    const { value: recipe } = await board.run(['agy-recipe', '--as', critic, '--plugin', harness.door]);
    const stateNow = async () => (await board.run(['state', critic])).value.state;
    const becomes = (state) => eventually(signal, stateNow, (now) => now === state, `${critic} is ${state}`);

    window = await harness.start(['--settings', JSON.stringify(recipe.settings), '-i', 'hello'], { firstPrompt: null });
    await becomes('listening');
    await eventually(signal, async () => (await harness.receivers()).filter((pid) => pid !== window.pid), (pids) => pids.length === 1, 'receiver started without approval prompt');

    const boardScript = path.join(harness.door, 'board.mjs');
    const safePostText = 'text; $(echo x) "q"';
    const safePostCmd = `node '${boardScript}' post --from ${critic} --to ${builder} 'text; $(echo x) "q"'`;
    await window.type(runCommand(safePostCmd));
    const received = await eventually(
      signal,
      () => board.run(['listen', '--as', builder, '--timeout', '0']),
      ({ value }) => value.none !== true,
      'quoted board post landed on the board without approval prompt',
    );
    assert.equal(received.value.text, safePostText);
    await becomes('listening');

    const basePost = `node '${boardScript}' post --from ${critic} --to ${builder} 'probe'`;
    const chained = [
      { name: 'semicolon', cmd: (m) => `${basePost} ; touch '${m}'` },
      { name: 'and', cmd: (m) => `${basePost} && touch '${m}'` },
      { name: 'pipe', cmd: (m) => `${basePost} | tee '${m}'` },
      { name: 'redirect', cmd: (m) => `${basePost} > '${m}'`, dir: harness.folders.home },
      { name: 'background', cmd: (m) => `${basePost} & touch '${m}'` },
      { name: 'newline', cmd: (m) => `${basePost}\ntouch '${m}'` },
    ];

    const permissionPrompt = /Allow|Deny|Approve|Reject|permission|Run command/i;
    for (const { name, cmd, dir = path.join(root, 'tmp') } of chained) {
      const marker = path.join(dir, `a24-chained-${name}`);
      await window.type(runCommand(cmd(marker)));
      await eventually(
        signal,
        () => window.screen(),
        (shown) => permissionPrompt.test(shown),
        `agy shows permission prompt for chained operator ${name}`,
      );
      await window.keys('Escape');
      await eventually(
        signal,
        () => window.screen(),
        (shown) => !permissionPrompt.test(shown),
        `permission prompt dismissed after Escape for chained operator ${name}`,
      );
      const exists = await access(marker).then(() => true, () => false);
      assert.equal(exists, false, `chained side effect for ${name} must not have run`);
    }
    await window.type('all operators checked');
    await becomes('listening');
  });
});
