import { describe, before, after, afterEach, casesInOrder, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { access, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newLocalBoard } from '../local/board-factory.mjs';
import { scratchFolders } from '../scratch.mjs';
import { allInTurn } from '../run-board.mjs';
import { HARNESS_SETUPS } from '../../values/harness-setups.mjs';
import { leftOutUnlessOffered, leftOutWhereOffered } from '../../values/harness-offers.mjs';
import { CRITICS_PLACE, MEMBERS, OWNER, OWNER_GRANTS } from '../../values/members.mjs';
import { failTurn, filedUnder, heldToolRuns, holdUntil, leftUnanswered } from '../../values/scripted-model/script.mjs';
import { installedHarness, startRealHarness } from './real-harness.mjs';
import { whatStood } from './what-stood.mjs';

const { builder, critic } = MEMBERS;

/** The undeliverable lease, short so a message no session can reach gets its fact within a case. */
const UNDELIVERABLE_MS = 2000;

/** `OWNER_GRANTS`, with the critic retired to the orchestrator. */
const CRITIC_RETIRED = { members: { ...OWNER_GRANTS.members, [critic]: { ...OWNER_GRANTS.members[critic], retiredTo: MEMBERS.orchestrator } } };

/**
 * Declares the flow every supported harness runs, against the real harness `name` and the scripted
 * model, on a local board of its own: each case states a guarantee the board makes to every
 * harness, and what the harness does differently is its row in `HARNESS_SETUPS`. The cases build on
 * the session the one before left (`casesInOrder`). Where the harness is not installed here, the
 * flow is left out, naming why.
 *
 * @param {keyof typeof HARNESS_SETUPS} name
 */
export function harnessFlow(name) {
  const setup = HARNESS_SETUPS[name];
  const installed = installedHarness(name);
  const newScratch = scratchFolders(`board-${name}-flow-`);

  describe(`${setup.name}, run for real against the scripted model, wakes, hands over and reads through each way a session ends and is taken up`, { skip: installed.leftOut }, () => {
    let board;
    let harness;
    let root;
    let window;
    let session;
    /** Whether the harness's end is recorded when it exits; where it is not, a case asserts nothing of it, as that is a limit and no promise. */
    const endRecorded = leftOutUnlessOffered(setup, 'exitRecorded') === false;
    /** Whether the receiver that served a session goes on serving it past a compaction; where not, its harness runs its start hooks again, which arm another. */
    const keepsReceiver = leftOutUnlessOffered(setup, 'compactionKeepingReceiver') === false;
    /** The message the aborted-turn cases follow: posted to the session in the turn its user aborted. */
    let handedBeforeTheAbort;
    before(async () => {
      board = await newLocalBoard({ leases: { undeliverable: UNDELIVERABLE_MS } });
      await board.grant(OWNER_GRANTS);
      await board.start();
      root = await newScratch();
      harness = await startRealHarness(name, { program: installed.program, root, member: critic, boardEnvironment: board.envOf(), boardFolder: board.folder });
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
    const recordNow = () => board.memberRecord(critic);
    const sessionNow = async () => (await recordNow())?.session;
    const becomes = (signal, state) => eventually(signal, stateNow, (now) => now === state, `${critic} is ${state}`);
    const readBy = (signal, posted) => eventually(signal, () => factsOf(posted), ({ read }) => read !== undefined, `message ${posted.id} is read`);
    const noReceiverLeft = (signal) => eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 0, 'no receiver runs once the harness has ended');

    /**
     * Holds the session in a turn whose model's answer is held until the case lets it go, and posts
     * `text` to it, which the session does not read while the turn is held. Resolves to the post, and
     * a function that lets the model answer, with text, and one that aborts the turn and resolves once the harness has given
     * the request up, so what the model answers from then on is not the turn's.
     */
    const postedWhileTheModelAnswers = async (signal, text) => {
      const prompt = `think about ${text}`;
      const asked = harness.model.pause();
      await window.type(prompt);
      await eventually(signal, () => asked.held, (held) => held.some((turn) => turn.text.includes(prompt)), 'the model is asked for its answer to the prompt');
      await becomes(signal, 'working');
      const abort = async () => {
        await harness.abort(window);
        await eventually(signal, () => asked.givenUp.length, (givenUp) => givenUp > 0, 'the harness waits for no answer to the turn aborted');
      };
      return { posted: await post(text), release: async () => asked.resume(), abort };
    };

    /**
     * Holds the session in a turn whose tool runs until its file is written, and posts `text` to it
     * once the tool runs. Resolves to the post, and a function that writes the file, ending the tool
     * wherever it still runs, and one that aborts the turn and resolves once the harness shows it has canceled the tool, so
     * the tool's end from then on is not the turn's.
     */
    const postedWhileAToolRuns = async (signal, text) => {
      const released = path.join(root, 'tmp', `release-${text.replaceAll(' ', '-')}`);
      await window.type(holdUntil(released));
      await eventually(signal, () => access(heldToolRuns(released)).then(() => true, () => false), (runs) => runs, 'the tool that holds the turn runs');
      const abort = async () => {
        await harness.abort(window);
        await eventually(signal, () => window.screen(), (screen) => setup.toolAborted(screen, released), 'the window shows the running tool canceled');
      };
      return { posted: await post(text), release: () => writeFile(released, ''), abort };
    };

    /** As `postedWhileAToolRuns`, and waits until the session is handed the post, inside the tool's result where the harness hands it there. */
    const handedWhileAToolRuns = async (signal, text) => {
      const held = await postedWhileAToolRuns(signal, text);
      await eventually(signal, () => board.handedTo(critic, session), (handed) => handed.includes(held.posted.id), `message ${held.posted.id} is handed to session ${session}`);
      return held;
    };

    /**
     * Takes the session up in a new process with `takeUp`, and waits until each of `messages` is read,
     * the session's model has been asked, with nobody typing, about each one unread at the take-up, a
     * request carrying it made after the take-up, and the model has been asked about each one at all,
     * so none was read where no model was shown it; then asserts what the contract promises
     * across processes: each message reaches the member, and each of the two runs that held the
     * session was handed it at most once. The model is slow to answer the first request after the
     * take-up that carries a message still unread, past the board's undeliverable bound, so a run
     * whose receiver looks again meanwhile would hand it again within the run. `exited` says the
     * session ended by its harness's exit, so the conversation taken up holds what the run before
     * handed and never sent where the harness saves that on exit.
     */
    const takenUpAndAskedAbout = async (signal, messages, takeUp, { exited = false } = {}) => {
      const unread = [];
      for (const posted of messages) if ((await factsOf(posted)).read === undefined) unread.push({ id: posted.id, carried: harness.model.carrying(posted.id) });
      const takenAt = { at: harness.model.requestsSoFar(), savedUnsent: exited && setup.savesUnsentOnExit };
      const slow = harness.model.pause(({ offersTools, ids }) => offersTools && unread.some(({ id }) => ids.includes(id)));
      window = await takeUp();
      if (unread.length > 0) await eventually(signal, () => slow.held.length, (held) => held > 0, 'the model is asked about a message unread at the take-up');
      if (unread.length > 0) await boundPassed(signal);
      slow.resume();
      for (const posted of messages) await readBy(signal, posted);
      await eventually(signal, () => unread.map(({ id, carried }) => harness.model.carrying(id) > carried), (asked) => asked.every(Boolean), 'the model is asked about each message unread at the take-up, with nobody typing');
      await eventually(signal, () => messages.map(({ id }) => harness.model.carrying(id)), (carried) => carried.every((requests) => requests > 0), 'the model is asked about each message read');
      await becomes(signal, 'listening');
      for (const { id } of messages) assert.ok(harness.model.handOversPerRun(id, [takenAt]).every((handed) => handed <= 1), `message ${id} was handed ${JSON.stringify(harness.model.handOversPerRun(id, [takenAt]))} times by the run before the take-up and the run after it, at most once by each; where it stood from the request before the take-up on: ${JSON.stringify(harness.model.whereShown(id, Math.max(0, takenAt.at - 1)), null, 1)}`);
    };

    /**
     * Waits until a message posted now to a member no session serves has its undeliverable fact,
     * so the board's undeliverable bound has passed since each earlier message was posted. The board
     * measures the bound from a message's last moment in reach, which is no earlier than its post.
     */
    const boundPassed = async (signal) => {
      const marker = (await board.run(['post', '--from', builder, '--to', MEMBERS.orchestrator, 'a marker of the bound'])).value;
      await eventually(signal, () => factsOf(marker), ({ undeliverable }) => undeliverable !== undefined, 'the undeliverable bound passes');
    };

    /** Ends the held turn's session with the harness's exit, mid-turn, and waits for its member to be offline, with no receiver left. */
    const exitedMidTurn = async (signal, release) => {
      await harness.exit(window);
      await release();
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
    };

    test('a session run for one prompt, which quits straight after its turn, leaves its member not present, its turn ended, with no receiver', { skip: setup.print === null && 'no case runs this harness for one prompt' }, async ({ signal }) => {
      await harness.print('hello');
      assert.equal(harness.model.turns.length > 0, true, 'the session asked the scripted model for its turn');
      const { turn, turnSince, layerChangedAt } = (await recordNow()) ?? {};
      assert.deepEqual([turn, layerChangedAt !== undefined, turnSince === layerChangedAt], ['out', true, true], 'the turn was recorded, and its end was the last of its events');
      assert.equal(await board.present(critic), false);
      await noReceiverLeft(signal);
    });

    test('a session starts and listens with one receiver; a message posted while it is idle wakes it, and is read and answered', async ({ signal }) => {
      window = await harness.start();
      await becomes(signal, 'listening');
      session = await sessionNow();
      assert.ok(session, 'the member record names the session');
      await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs for the session');
      const posted = await post('idle wake');
      const facts = await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
      assert.ok(facts.read !== undefined && facts.read <= facts.answered, `read ${facts.read} no later than answered ${facts.answered}`);
      await becomes(signal, 'listening');
    });

    test("a turn is renewed while it runs, before its model is asked or once its model has called its tool, and again once its tool ends, before the model is asked for its next answer", async ({ signal }) => {
      const released = path.join(root, 'tmp', 'release-renewals');
      const hold = holdUntil(released);
      const asked = harness.model.pause();
      await window.type(hold);
      await eventually(signal, () => asked.held, (held) => held.some(({ text }) => text.includes(hold)), 'the model is asked for its answer to the prompt');
      const beforeTheModel = await eventually(signal, recordNow, ({ turn }) => turn === 'in', 'the turn the prompt started is recorded');
      asked.resume();
      await eventually(signal, () => access(heldToolRuns(released)).then(() => true, () => false), (runs) => runs, 'the tool that holds the turn runs');
      const renewed = ({ turn, layerChangedAt }) => turn === 'in' && (beforeTheModel.layerChangedAt > beforeTheModel.turnSince || layerChangedAt > beforeTheModel.layerChangedAt);
      const whileItRuns = await eventually(signal, recordNow, renewed, 'the turn is renewed while it runs, before its model is asked or once its model has called the tool, while the tool still runs');
      const pause = harness.model.pause();
      const answered = harness.model.turns.length;
      await writeFile(released, '');
      await eventually(signal, () => pause.held, (held) => held.some(({ carriesToolResult, running }) => carriesToolResult && running === undefined), "the model is asked for its answer to the tool's result");
      const { turn, layerChangedAt } = await recordNow();
      assert.equal(harness.model.turns.length, answered, 'the model has answered nothing since it paused');
      assert.equal(turn, 'in');
      assert.ok(layerChangedAt > whileItRuns.layerChangedAt, "the turn was renewed once its tool ended");
      pause.resume();
      await becomes(signal, 'listening');
    });

    test('a message posted mid-turn is read by its session, which does not reply to it, and the session listens again once the turn ends', async ({ signal }) => {
      const { posted, release } = await handedWhileAToolRuns(signal, `busy wake ${leftUnanswered()}`);
      await release();
      await readBy(signal, posted);
      await becomes(signal, 'listening');
      assert.equal((await factsOf(posted)).answered, undefined, 'the session did not reply, so its own read is what recorded it');
    });

    test('A44 what its owner types is a thread on the board where their agent works, with the closing reply in it; what the agent files under it with `board ask` joins it, and what they typed in a turn they aborted is one with no reply, once the next turn ends', { skip: leftOutUnlessOffered(setup, 'ownerThreads') }, async ({ signal }) => {
      const saidInThreadOf = async (text) => {
        const { threads } = (await board.run(['threads', '--as', OWNER])).value;
        const all = await Promise.all(threads.map(async ({ id }) => (await board.run(['thread', id, '--as', OWNER])).value.posts));
        return all.filter(([first]) => first.text === text).map((posts) => posts.map(({ from, text: said }) => [from, said]));
      };
      const kept = (text, replies) => eventually(signal, () => saidInThreadOf(text), ([posts = []]) => posts.length === 1 + replies.length, `the thread that ${JSON.stringify(text)} starts holds what was said`)
        .then((threads) => assert.deepEqual(threads, [[[OWNER, text], ...replies.map((reply) => [critic, reply])]]));
      await window.type('an ask of the owner');
      await kept('an ask of the owner', ['OK']);
      const [{ id: thread, project, effort }] = (await board.run(['threads', '--as', OWNER])).value.threads;
      assert.deepEqual({ project, effort }, CRITICS_PLACE);
      await window.type(filedUnder(thread));
      const joined = await eventually(signal, async () => (await board.run(['thread', thread, '--as', OWNER])).value.posts, ({ length }) => length === 4, 'what the agent filed under the first ask, and its reply, join its thread');
      assert.deepEqual(joined.slice(2).map(({ from, text }) => [from, text]), [[OWNER, filedUnder(thread)], [critic, 'DONE']]);
      const released = path.join(root, 'tmp', 'release-ask');
      const cutShort = holdUntil(released);
      await window.type(cutShort);
      await eventually(signal, () => access(heldToolRuns(released)).then(() => true, () => false), (runs) => runs, 'the tool that holds the turn runs');
      const asked = harness.model.pause();
      await writeFile(released, '');
      await eventually(signal, () => asked.held, (held) => held.some(({ carriesToolResult, running }) => carriesToolResult && running === undefined), "the model is asked for its answer to the tool's result, so its harness no longer gives the prompt back to its user");
      await harness.abort(window);
      await eventually(signal, () => asked.givenUp.length, (givenUp) => givenUp > 0, 'the harness has aborted the turn, and waits for no answer');
      asked.resume();
      await window.type('the ask after it');
      const answered = await eventually(signal, () => harness.model.turns.findLast(({ text }) => text.includes('the ask after it')), (turn) => turn !== undefined, 'the model answers the prompt after the abort');
      await kept('the ask after it', [answered.decision.text]);
      await kept(cutShort, []);
      await becomes(signal, 'listening');
    });

    test('a turn that ends on a model error ends, and its member listens; the next post is read', { skip: leftOutUnlessOffered(setup, 'endOnModelError') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const { since: listeningSince } = (await board.run(['state', critic])).value;
      await window.type(failTurn());
      await eventually(signal, () => harness.model.turns, (turns) => turns.some(({ decision }) => 'refuse' in decision), 'the model refuses the turn');
      await eventually(signal, () => board.run(['state', critic]), ({ value }) => value.state === 'listening' && value.since > listeningSince, `${critic} listens again once the refused turn has ended`);
      const next = await post('after the model error');
      await readBy(signal, next);
      await becomes(signal, 'listening');
    });

    test('an aborted turn ends, and its member listens with one receiver; a message posted in it is read, or undeliverable while the member listens', { skip: leftOutUnlessOffered(setup, 'abortEndsTurn') }, async ({ signal }) => {
      const { posted, release, abort } = await postedWhileTheModelAnswers(signal, 'before the abort');
      const shown = (what, description) => eventually(signal, () => window.screen(), (screen) => setup.takesBack[what](screen, posted.id), description);
      if (setup.takesBack !== null) await shown('queued', `message ${posted.id} waits in the harness's queue`);
      await abort();
      if (setup.takesBack !== null) await shown('taken', `the abort took message ${posted.id} back into the editor`);
      await release();
      await becomes(signal, 'listening');
      await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver serves the session');
      const outcome = await eventually(signal, () => factsOf(posted), ({ read, undeliverable }) => read !== undefined || undeliverable !== undefined, `message ${posted.id} has an outcome`);
      assert.ok(outcome.read !== undefined || outcome.undeliverable.state === 'listening', JSON.stringify(outcome));
      if (setup.takesBack !== null) assert.equal(outcome.read, undefined, 'a message the abort took back into the editor is not read while it waits there');
      handedBeforeTheAbort = posted;
    });

    test('after an aborted turn the next post is read with no prompt typed, and once its user empties the editor, reloads where the harness can in the same run, and sends a prompt of their own, what the abort left there is read, each message handed to the model once', { skip: leftOutUnlessOffered(setup, 'wakeAfterAbort') }, async ({ signal }) => {
      const next = await post('after the abort');
      await readBy(signal, next);
      await becomes(signal, 'listening');
      if (setup.clearEditor.length > 0) await window.keys(...setup.clearEditor);
      if (setup.reloadKeepingRun !== null) {
        const { waiter: before } = await recordNow();
        await window.type(setup.reloadKeepingRun);
        await eventually(signal, recordNow, ({ waiter }) => waiter !== undefined && waiter !== before, 'a receiver arms for the session reloaded');
        await becomes(signal, 'listening');
      }
      await window.type('words of my own');
      await readBy(signal, handedBeforeTheAbort);
      await becomes(signal, 'listening');
      assert.deepEqual([handedBeforeTheAbort, next].map(({ id }) => harness.model.handOvers(id)), [1, 1], 'each message was handed to the model once');
    });

    test('after an aborted turn, what waited is read once its user sends a prompt, each message handed to the model once', { skip: leftOutWhereOffered(setup, 'wakeAfterAbort') || leftOutUnlessOffered(setup, 'abortEndsTurn') }, async ({ signal }) => {
      const next = await post('after the abort');
      await eventually(signal, () => factsOf(next), ({ undeliverable }) => undeliverable?.state === 'listening', `message ${next.id} waits, undeliverable while the member listens`);
      await window.type('go on');
      for (const waited of [handedBeforeTheAbort, next]) await readBy(signal, waited);
      await becomes(signal, 'listening');
      assert.deepEqual([handedBeforeTheAbort, next].map(({ id }) => harness.model.handOvers(id)), [1, 1]);
    });

    test('a turn aborted where its harness does not tell the board leaves its member working; what was posted in it, or after it, is read once its user sends a prompt, each message handed to the model once, whether a tool ran or the model was answering', { skip: leftOutWhereOffered(setup, 'abortEndsTurn') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const inATool = await postedWhileAToolRuns(signal, 'aborted while a tool runs');
      await inATool.abort();
      await inATool.release();
      const answering = await postedWhileTheModelAnswers(signal, 'aborted while the model answers');
      await answering.abort();
      await answering.release();
      const next = await post('after the aborts');
      const waited = [inATool.posted, answering.posted, next];
      assert.equal(await stateNow(), 'working', 'no hook told the board the turn was aborted');
      assert.deepEqual(await Promise.all(waited.map(async (posted) => (await factsOf(posted)).read)), [undefined, undefined, undefined], 'nothing posted is read before the prompt');
      await window.type('go on');
      for (const posted of waited) await readBy(signal, posted);
      await becomes(signal, 'listening');
      assert.deepEqual(waited.map(({ id }) => harness.model.handOvers(id)), [1, 1, 1], 'each message was handed to the model once');
    });

    test('compaction between turns keeps the session and leaves one receiver serving it, the one that served it before unless its harness runs its start hooks again, and a message posted after it is read', async ({ signal }) => {
      const serving = async () => ({ waiter: (await recordNow()).waiter, receivers: await harness.receivers() });
      await becomes(signal, 'listening');
      await harness.taskEnded(window, session);
      const before = await serving();
      await window.type(setup.compact);
      await eventually(signal, () => window.screen(), (shown) => setup.compacted.test(shown), 'the window shows the session compacted');
      await becomes(signal, 'listening');
      assert.equal(await sessionNow(), session);
      await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver serves the compacted session');
      if (keepsReceiver) assert.deepEqual(await serving(), before, 'the receiver that served the session before the compaction serves it after');
      const posted = await post('after compaction');
      await readBy(signal, posted);
      await becomes(signal, 'listening');
    });

    test('compaction mid-turn keeps the run, so a message handed before it is not handed again, and is read after it', { skip: leftOutUnlessOffered(setup, 'compactionMidTurn') }, async ({ signal }) => {
      const { posted, release } = await handedWhileAToolRuns(signal, 'before compaction');
      const answeredBefore = harness.model.turns.length;
      await harness.compact(window);
      await eventually(signal, () => harness.model.turns.slice(answeredBefore), (turns) => turns.some(({ text }) => setup.summarises.test(text)), 'the model is asked to summarise the session');
      await readBy(signal, posted);
      assert.equal(await sessionNow(), session);
      await release();
      await becomes(signal, 'listening');
      assert.equal(harness.model.handOvers(posted.id), 1, 'the session was handed the message once, by the run compaction kept');
    });

    test('a session its user starts again in its own process between turns has its member listen with a receiver of its own, and a message posted after it is read', { skip: leftOutUnlessOffered(setup, 'restartInProcess') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const { waiter: before } = await recordNow();
      await window.type(setup.restart);
      await eventually(signal, recordNow, ({ waiter }) => waiter !== undefined && waiter !== before, 'a receiver arms for the session started again');
      await becomes(signal, 'listening');
      await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver serves the session started again');
      session = await sessionNow();
      const posted = await post('after the restart');
      await readBy(signal, posted);
      await becomes(signal, 'listening');
    });

    test('a session ended by its exit between turns, while its receiver waits, leaves its member offline with no receiver, its end recorded where its harness offers that; the session taken up listens again', { skip: leftOutUnlessOffered(setup, 'resume') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const ending = window;
      await harness.exit(ending);
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
      const { harness: exited, ended } = await recordNow();
      assert.equal(exited?.pid, ending.pid, 'the record names the harness process that exited');
      if (endRecorded) assert.notEqual(ended, undefined, 'the record names when its harness ended');
      window = await harness.resume(session);
      await becomes(signal, 'listening');
      assert.equal(await sessionNow(), session);
    });

    test('a harness killed outright between turns, while its receiver waits, leaves its member offline with no receiver and its end recorded by that receiver; the session taken up listens again', { skip: leftOutUnlessOffered(setup, 'resume') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const killed = window;
      process.kill(killed.pid, 'SIGKILL');
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
      const { harness: recorded, ended } = await recordNow();
      assert.deepEqual([recorded?.pid, ended !== undefined], [killed.pid, true], 'the record names the harness process the kill ended, and when it ended');
      window = await harness.resume(session);
      await becomes(signal, 'listening');
      assert.equal(await sessionNow(), session);
    });

    test('A54 a message returned while its member\'s session was ended is not handed to the session taken up, which reads the next post', { skip: leftOutUnlessOffered(setup, 'resume') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      await harness.exit(window);
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
      const returned = await post('before the retirement');
      await board.grant(CRITIC_RETIRED);
      await eventually(signal, () => factsOf(returned), (facts) => facts.returned !== undefined, `message ${returned.id} is returned`);
      await board.grant(OWNER_GRANTS);
      await board.afterAPass({ from: builder, to: MEMBERS.orchestrator });
      const next = await post('once the retirement was undone');
      await takenUpAndAskedAbout(signal, [next], () => harness.resume(session));
      assert.deepEqual([(await factsOf(returned)).read, harness.model.carrying(returned.id)], [undefined, 0], 'the session was not handed the message returned');
    });

    test('the harness killed outright leaves its member offline with no receiver, and a post to it undeliverable offline; the resumed session is asked about that and what it was handed in a running tool and never read, with nobody typing, each run handed each at most once', { skip: leftOutUnlessOffered(setup, 'resume') }, async ({ signal }) => {
      const handed = await handedWhileAToolRuns(signal, 'before the kill');
      process.kill(window.pid, 'SIGKILL');
      await handed.release();
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
      assert.equal((await recordNow()).harness?.pid, window.pid, 'the record names the harness process the kill ended, so a reader on its host sees it gone');
      const posted = await post('while killed');
      const { undeliverable } = await eventually(signal, () => factsOf(posted), (facts) => facts.undeliverable !== undefined, `message ${posted.id} is undeliverable`);
      assert.equal(undeliverable.state, 'offline');
      await takenUpAndAskedAbout(signal, [handed.posted, posted], () => harness.resume(session));
      assert.equal(await sessionNow(), session);
    });

    test('the harness killed while its model answers a request carrying a message handed in a running tool leaves its member offline, and the resumed session reads it, asked about it with nobody typing where it was unread, each run handed it at most once', { skip: leftOutUnlessOffered(setup, 'resume') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const handed = await handedWhileAToolRuns(signal, 'before the answer');
      const asked = harness.model.pause(({ offersTools, ids }) => offersTools && ids.includes(handed.posted.id));
      await handed.release();
      await eventually(signal, () => asked.held.length, (held) => held > 0, `the model is asked about message ${handed.posted.id}`);
      process.kill(window.pid, 'SIGKILL');
      asked.resume();
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
      await takenUpAndAskedAbout(signal, [handed.posted], () => harness.resume(session));
      assert.equal(await sessionNow(), session);
    });

    test('a message posted while the model is slow to answer is not undeliverable while its member works; a session that exits mid-turn leaves its member offline with no receiver, its end recorded where its harness offers that, and continuing it is asked about what was posted in its turn and never read, with nobody typing, each run handed it at most once', { skip: leftOutUnlessOffered(setup, 'continue') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const { posted, release } = await postedWhileTheModelAnswers(signal, 'before the exit');
      await boundPassed(signal);
      assert.equal((await factsOf(posted)).undeliverable, undefined, 'a message unread while its member works, its model slow to answer, is not undeliverable');
      assert.equal(await stateNow(), 'working');
      await exitedMidTurn(signal, release);
      if (endRecorded) assert.notEqual((await recordNow()).ended, undefined, 'the record names when its harness ended');
      await takenUpAndAskedAbout(signal, [posted], () => harness.continue(), { exited: true });
      assert.equal(await sessionNow(), session);
    });

    test('a session whose window is closed mid-turn leaves its member offline with no receiver, its end recorded where its harness offers that; a session forked from it is a new session, which is asked about what was posted in its turn and never read, with nobody typing, each run handed it at most once', { skip: leftOutUnlessOffered(setup, 'fork') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const { posted, release } = await postedWhileTheModelAnswers(signal, 'before the window closed');
      await window.close();
      await release();
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
      if (endRecorded) assert.notEqual((await recordNow()).ended, undefined, 'the record names when its harness ended');
      await takenUpAndAskedAbout(signal, [posted], () => harness.fork(session));
      assert.notEqual(await sessionNow(), session);
    });

    test("a prompt whose board cannot be opened tells its user why, in the session's own window, as its harness shows a door's message", { skip: leftOutUnlessOffered(setup, 'tellsUser') }, async ({ signal }) => {
      if (await window.ended()) window = await harness.start();
      const config = board.envOf().BOARD_CONFIG;
      await rename(config, `${config}.away`);
      try {
        await window.type('a prompt whose board cannot be opened');
        await eventually(signal, () => window.screen(), (shown) => shown.includes('bad-config'), 'the window shows why the board could not be opened');
      } finally {
        await rename(`${config}.away`, config);
      }
    });
  });
}
