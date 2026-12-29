import { describe, before, after, afterEach, casesInOrder, test as standaloneTest, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newLocalBoard } from '../support/places/local/board-factory.mjs';
import { scratchFolders } from '../support/places/scratch.mjs';
import { allInTurn } from '../support/places/run-board.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';
import { failTurn, runCommand } from '../support/values/scripted-model/script.mjs';
import { installedHarness, startRealHarness } from '../support/places/real-harness/real-harness.mjs';
import { harnessFlow } from '../support/places/real-harness/harness-flow.mjs';
import { whatStood } from '../support/places/real-harness/what-stood.mjs';

harnessFlow('agy');

const { builder, critic } = MEMBERS;
const installed = installedHarness('agy');
const newScratch = scratchFolders('board-agy-parity-');

describe('agy parity: launch reachability (A22), resume reachability (A23), messages without a pause (S5), a message in a call that fails (S7) and the conversations of one process (A25)', { skip: installed.leftOut }, () => {
  let board;
  let harness;
  let window;
  let session;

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
  /** Asserts that the `from`th turn the model was asked carries what the board's `hook` tells it, to start the receiver, and that the model ran the command it names. */
  const askedToStartItsReceiver = (from, hook) => {
    const { text, added = '', decision } = harness.model.turns[from];
    const asked = `${text}\n${added}`;
    assert.match(asked, new RegExp(`injected by a ${hook} hook:`), 'what the model was first asked');
    assert.match(asked, /^Start the agent board's receiver now: /m, 'what the model was first asked');
    assert.match(decision.shell ?? '', /board-receive\.mjs/);
    assert.ok(asked.includes(`\n${decision.shell}\n`), 'the model ran the command it was told to');
  };
  const noReceiverLeft = (signal) => eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 0, 'no receiver runs once the harness has ended');

  test('A22 launching agy with -i has its agent told to start its receiver as the session starts, and a post is handed once and answered', async ({ signal }) => {
    window = await harness.start(['-i', 'hello'], { firstPrompt: null });
    await becomes(signal, 'listening');
    session = await sessionNow();
    assert.ok(session, 'the member record names the session');
    await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs for the session');
    askedToStartItsReceiver(0, 'SessionStart');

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

    const from = harness.model.turns.length;
    window = await harness.resume(session);
    await becomes(signal, 'listening');
    assert.equal(await sessionNow(), session, 'resumed under the same conversation id');
    askedToStartItsReceiver(from, 'PreInvocation');

    const posted = await post('a23 resume wake');
    await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once after resume');
    assert.equal(await sessionNow(), session);
    await becomes(signal, 'listening');
  });

  test("S5 twelve messages posted without a pause, each as the last is read, are each handed once and read, and no turn's end asks for a receiver, with nothing typed", async ({ signal }) => {
    await becomes(signal, 'listening');
    const from = harness.model.turns.length;
    const posted = [];
    for (let count = 1; count <= 12; count += 1) {
      const message = await post(`s5 message ${count}`);
      posted.push(message);
      await eventually(signal, () => factsOf(message), ({ read }) => read !== undefined, `message ${count}, ${message.id}, is read`);
    }
    await becomes(signal, 'listening');
    assert.deepEqual(posted.map(({ id }) => harness.model.handOvers(id)), posted.map(() => 1), 'each message handed once');

    const linesAsked = harness.model.turns.slice(from).flatMap(({ text, added = '' }) => `${text}\n${added}`.split('\n'));
    // Looked for anywhere in a line, as agy sets words of its own before what a turn's end asks.
    const requests = linesAsked.filter((line) => line.includes("Start the agent board's receiver now: "));
    const byAModelCall = linesAsked.filter((line) => line === 'Then go on with what you were doing.');
    assert.ok(requests.length > 0, 'the receiver was asked for');
    assert.equal(byAModelCall.length, requests.length, 'each request was made by a model call, whose words these are');
  });

  test('S7 a message handed over during a model call that then fails is read, with nothing typed', async ({ signal }) => {
    await becomes(signal, 'listening');
    const asked = harness.model.pause();
    await window.type(failTurn());
    await eventually(signal, () => asked.held, (held) => held.some(({ text }) => text.includes(failTurn())), 'the model is asked for the answer it will refuse');
    const message = await post('s7 message');
    await eventually(signal, async () => board.handedTo(critic, await sessionNow()), (handed) => handed.includes(message.id), `message ${message.id} is handed over`);
    await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 0, 'the receiver that handed it over has ended');
    asked.resume();

    await eventually(signal, () => factsOf(message), ({ read }) => read !== undefined, `message ${message.id} is read`);
    assert.ok(harness.model.turns.some(({ text, decision }) => 'refuse' in decision && text.includes(failTurn())), 'the call it was handed over in failed');
    assert.equal(harness.model.handOvers(message.id), 1, 'message handed once');
    await becomes(signal, 'listening');
  });

  test("A25 after /new in a live agy process the new conversation's receiver serves, the old conversation's stands by and its model is asked nothing, and a post is handed once, to the new one", async ({ signal }) => {
    await becomes(signal, 'listening');
    const [oldPid] = await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs before /new');
    const oldSession = await sessionNow();

    await window.type('before-new-marker');
    await eventually(signal, () => window.screen(), (shown) => shown.includes('before-new-marker'), 'marker prompt appears in pane before /new');
    await becomes(signal, 'listening');
    const answeredBefore = harness.model.turns.length;
    const askedInTheOld = () => harness.model.turns.slice(answeredBefore).filter(({ text }) => text.includes(oldSession));

    await window.type('/new');
    await eventually(signal, () => window.screen(), (shown) => !shown.includes('before-new-marker'), 'agy clears the old conversation pane after /new');
    await window.type('hello in new conversation');
    const newSession = await eventually(signal, sessionNow, (now) => now !== undefined && now !== oldSession, 'member record switches to the new conversation');
    await becomes(signal, 'listening');

    const posted = await post('a25 after new');
    await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once to the new conversation');
    await becomes(signal, 'listening');
    assert.equal(await sessionNow(), newSession);
    assert.ok((await harness.receivers()).includes(oldPid), "the old conversation's receiver runs on");
    assert.deepEqual(askedInTheOld(), [], 'the old conversation was asked nothing');
  });

  test('A25 a side question asked with /btw and dismissed leaves the member reachable: the conversation it was asked in serves again, not one prompted before it, and its post is handed once and answered, with nothing typed', async ({ signal }) => {
    const [before, stood] = [await sessionNow(), await harness.receivers()];
    await window.type('/btw what is this');
    await eventually(signal, sessionNow, (now) => now !== before, "the member record switches to the side question's conversation");
    await becomes(signal, 'listening');
    await window.keys('Escape');
    await eventually(signal, () => harness.receivers(), (pids) => pids.length === stood.length && pids.every((pid) => stood.includes(pid)), "the side question's receiver goes with it");

    const posted = await post('a25 after btw');
    await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.equal(harness.model.handOvers(posted.id), 1, 'message handed once');
    const [asked] = harness.model.turns.filter(({ text, added = '' }) => `${text}\n${added}`.includes(posted.id));
    assert.ok(asked.text.includes(before), 'handed to the conversation the question was asked in');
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
