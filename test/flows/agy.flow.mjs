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

const sendBackRecord = (harness, session) =>
  path.join(harness.folders.home, '.gemini', 'antigravity-cli', 'brain', session, 'scratch', 'agent-board-send-back.json');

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

  test('A22 launching agy with -i arms its receiver during the first turn via SessionStart without Stop send-back, and a post is handed once and answered', async ({ signal }) => {
    window = await harness.start(['-i', 'hello'], { firstPrompt: null });
    await becomes(signal, 'listening');
    session = await sessionNow();
    assert.ok(session, 'the member record names the session');
    await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs for the session');
    const record = JSON.parse(await readFile(sendBackRecord(harness, session), 'utf8'));
    assert.equal(record.startTold?.trigger, 'session-start', `expected SessionStart (session-start) trigger in send-back record: ${JSON.stringify(record)}`);
    assert.equal(record.stopTold, undefined, `expected no Stop send-back needed: ${JSON.stringify(record)}`);
    launchRunKey = record.startTold.runKey;

    const posted = await post('a22 launch wake');
    const facts = await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.ok(facts.read !== undefined && facts.read <= facts.answered);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once');
    await becomes(signal, 'listening');
  });

  test('A23 resuming agy with --conversation arms its receiver via PreInvocation without Stop send-back, and a post is handed once under the same conversation id', async ({ signal }) => {
    await harness.exit(window);
    await becomes(signal, 'offline');
    await noReceiverLeft(signal);

    window = await harness.resume(session);
    await becomes(signal, 'listening');
    assert.equal(await sessionNow(), session, 'resumed under the same conversation id');
    const record = JSON.parse(await readFile(sendBackRecord(harness, session), 'utf8'));
    assert.ok(record.startTold?.runKey, `resumed run recorded startTold.runKey: ${JSON.stringify(record)}`);
    assert.notEqual(record.startTold.runKey, launchRunKey, 'startTold recorded for the new process run');
    assert.equal(record.startTold.trigger, 'first-model-call', `expected PreInvocation (first-model-call) trigger on resume: ${JSON.stringify(record)}`);
    assert.notEqual(record.stopTold?.runKey, record.startTold.runKey, `expected no Stop send-back on resumed run: ${JSON.stringify(record)}`);

    const posted = await post('a23 resume wake');
    await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once after resume');
    assert.equal(await sessionNow(), session);
    await becomes(signal, 'listening');
  });

  test('A25 /new in a live agy process exits the old conversation receiver on its own with no message sent, arms a new receiver, and hands a post once to the new conversation', async ({ signal }) => {
    await becomes(signal, 'listening');
    const [oldPid] = await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs before /new');
    const oldSession = await sessionNow();

    await window.type('before-new-marker');
    await eventually(signal, () => window.screen(), (shown) => shown.includes('before-new-marker'), 'marker prompt appears in pane before /new');
    await becomes(signal, 'listening');

    await window.type('/new');
    await eventually(signal, () => window.screen(), (shown) => !shown.includes('before-new-marker'), 'agy clears the old conversation pane after /new');
    await window.type('hello in new conversation');

    await eventually(signal, () => isRunning(oldPid), (running) => !running, `old receiver ${oldPid} exits on its own after /new`);
    await eventually(signal, sessionNow, (now) => now !== undefined && now !== oldSession, 'member record switches to the new conversation');
    await becomes(signal, 'listening');
    const receivers = await eventually(signal, () => harness.receivers(), (pids) => pids.length === 1 && pids[0] !== oldPid, 'a new receiver runs for the new conversation');
    assert.notEqual(receivers[0], oldPid);

    const posted = await post('a25 after new');
    await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once to the new conversation');
    await becomes(signal, 'listening');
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
