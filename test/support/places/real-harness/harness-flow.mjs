import { describe, before, after, casesInOrder, eventually } from '../../values/watchdog.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newLocalBoard } from '../local/board-factory.mjs';
import { scratchFolders } from '../scratch.mjs';
import { allInTurn } from '../run-board.mjs';
import { HARNESS_SETUPS, leftOutUnlessOffered } from '../../values/harness-setups.mjs';
import { GRANTS, MEMBERS } from '../../values/members.mjs';
import { holdUntil } from '../../values/scripted-model/script.mjs';
import { installedHarness, startRealHarness } from './real-harness.mjs';

const { builder, critic } = MEMBERS;

/** The undeliverable lease, short so a message no session can reach gets its fact within a case. */
const UNDELIVERABLE_MS = 2000;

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
    before(async () => {
      board = await newLocalBoard({ leases: { undeliverable: UNDELIVERABLE_MS } });
      await board.grant(GRANTS);
      await board.start();
      root = await newScratch();
      harness = await startRealHarness(name, { program: installed.program, root, member: critic, boardEnvironment: board.envOf(), boardFolder: board.folder });
    });
    after(() => allInTurn([() => harness?.close(), () => board?.close(), () => harness?.nothingLeftRunning()]));
    const test = casesInOrder();

    const post = async (text) => (await board.run(['post', '--from', builder, '--to', critic, text])).value;
    const factsOf = async ({ id }) => (await board.run(['facts', id, '--as', builder])).value;
    const stateNow = async () => (await board.run(['state', critic])).value.state;
    const recordNow = () => board.memberRecord(critic);
    const sessionNow = async () => (await recordNow())?.session;
    const becomes = (signal, state) => eventually(signal, stateNow, (now) => now === state, `${critic} is ${state}`);
    const readBy = (signal, posted) => eventually(signal, () => factsOf(posted), ({ read }) => read !== undefined, `message ${posted.id} is read`);
    const noReceiverLeft = (signal) => eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 0, 'no receiver runs once the harness has ended');

    /**
     * Holds the session in a turn whose tool runs until its file is written, and posts `text` to it,
     * which the session is handed and does not read while the turn is held. Resolves to the post, and
     * a function that writes the file, ending the tool wherever it still runs.
     */
    const handedInAHeldTurn = async (signal, text) => {
      const released = path.join(root, 'tmp', `release-${text.replaceAll(' ', '-')}`);
      await window.type(holdUntil(released));
      await becomes(signal, 'working');
      const posted = await post(text);
      await eventually(signal, () => board.handedTo(critic, session), (handed) => handed.includes(posted.id), `message ${posted.id} is handed to session ${session}`);
      return { posted, release: () => writeFile(released, '') };
    };

    /** Ends the held turn's session with the harness's exit, mid-turn, and waits for its member to be offline, with no receiver left. */
    const exitedMidTurn = async (signal, release) => {
      await harness.exit(window);
      await release();
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
    };

    test('a session starts and listens with one receiver; a message posted while it is idle wakes it, and is read and answered', async ({ signal }) => {
      window = await harness.start();
      await becomes(signal, 'listening');
      session = await sessionNow();
      assert.ok(session, 'the member record names the session');
      await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver runs for the session');
      const posted = await post('idle wake');
      const facts = await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
      assert.ok(facts.read <= facts.answered, `read ${facts.read} before answered ${facts.answered}`);
      await becomes(signal, 'listening');
    });

    test("a turn's tool renews the turn as it starts, and again as it ends, before the model is asked for its next answer", async ({ signal }) => {
      const released = path.join(root, 'tmp', 'release-renewals');
      await window.type(holdUntil(released));
      const started = await eventually(signal, recordNow, ({ turn, layerChangedAt, turnSince }) => turn === 'in' && layerChangedAt > turnSince, "the tool's start renews the turn");
      const pause = harness.model.pause();
      const answered = harness.model.turns.length;
      await writeFile(released, '');
      await eventually(signal, () => pause.held, (held) => held.some(({ carriesToolResult, running }) => carriesToolResult && running === undefined), "the model is asked for its answer to the tool's result");
      const { turn, layerChangedAt } = await recordNow();
      assert.equal(harness.model.turns.length, answered, 'the model has answered nothing since it paused');
      assert.equal(turn, 'in');
      assert.ok(layerChangedAt > started.layerChangedAt, "the tool's end renewed the turn");
      pause.resume();
      await becomes(signal, 'listening');
    });

    test('a message posted mid-turn is read, and the session listens again once the turn ends', async ({ signal }) => {
      const { posted, release } = await handedInAHeldTurn(signal, 'busy wake');
      await release();
      await readBy(signal, posted);
      await becomes(signal, 'listening');
    });

    test('compaction between turns keeps the session and leaves one receiver serving it, and a message posted after it is read', async ({ signal }) => {
      await becomes(signal, 'listening');
      await window.type(setup.compact);
      await eventually(signal, () => window.screen(), (shown) => setup.compacted.test(shown), 'the window shows the session compacted');
      await becomes(signal, 'listening');
      assert.equal(await sessionNow(), session);
      await eventually(signal, () => harness.receivers(), (receivers) => receivers.length === 1, 'one receiver serves the compacted session');
      const posted = await post('after compaction');
      await readBy(signal, posted);
      await becomes(signal, 'listening');
    });

    test('compaction between turns keeps the receiver that served the session before it', { skip: leftOutUnlessOffered(setup, 'compactionKeepingReceiver') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const serving = async () => ({ waiter: (await recordNow()).waiter, receivers: await harness.receivers() });
      const before = await serving();
      await window.type(setup.compact);
      await eventually(signal, () => window.screen(), (shown) => setup.compacted.test(shown), 'the window shows the session compacted');
      await becomes(signal, 'listening');
      assert.deepEqual(await serving(), before, 'the receiver that served the session before the compaction serves it after');
    });

    test('compaction mid-turn keeps the run, so a message handed before it is not handed again, and is read after it', { skip: leftOutUnlessOffered(setup, 'compactionMidTurn') }, async ({ signal }) => {
      const { posted, release } = await handedInAHeldTurn(signal, 'before compaction');
      await harness.compact(window);
      await eventually(signal, () => window.screen(), (shown) => setup.compacted.test(shown), 'the window shows the session compacted');
      await readBy(signal, posted);
      assert.equal(await sessionNow(), session);
      await release();
      await becomes(signal, 'listening');
      assert.equal(harness.model.handOvers(posted.id), 1, 'the session was handed the message once, by the run compaction kept');
    });

    test('the harness killed outright leaves its member offline with no receiver, and a post to it undeliverable offline; the resumed session reads that and what it was handed and never read, each handed to the model once', { skip: leftOutUnlessOffered(setup, 'resume') }, async ({ signal }) => {
      const handed = await handedInAHeldTurn(signal, 'before the kill');
      process.kill(window.pid, 'SIGKILL');
      await handed.release();
      await becomes(signal, 'offline');
      await noReceiverLeft(signal);
      const posted = await post('while killed');
      const { undeliverable } = await eventually(signal, () => factsOf(posted), (facts) => facts.undeliverable !== undefined, `message ${posted.id} is undeliverable`);
      assert.equal(undeliverable.state, 'offline');
      window = await harness.resume(session);
      await readBy(signal, handed.posted);
      await readBy(signal, posted);
      await becomes(signal, 'listening');
      assert.equal(await sessionNow(), session);
      assert.deepEqual([handed.posted, posted].map(({ id }) => harness.model.handOvers(id)), [1, 1], 'the model was handed each message once');
    });

    test('a session that exits mid-turn records its harness ended and leaves its member offline with no receiver, and continuing it reads what it was handed and never read, handed to the model once', { skip: leftOutUnlessOffered(setup, 'continue') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const { posted, release } = await handedInAHeldTurn(signal, 'before the exit');
      await exitedMidTurn(signal, release);
      assert.ok((await recordNow()).ended, 'the record names when its harness ended');
      window = await harness.continue();
      await readBy(signal, posted);
      await becomes(signal, 'listening');
      assert.equal(await sessionNow(), session);
      assert.equal(harness.model.handOvers(posted.id), 1, 'the model was handed the message once');
    });

    test('a session forked from one that exited mid-turn is a new session, which reads what the one it forked was handed and never read, handed to the model once', { skip: leftOutUnlessOffered(setup, 'fork') }, async ({ signal }) => {
      await becomes(signal, 'listening');
      const { posted, release } = await handedInAHeldTurn(signal, 'before the fork');
      await exitedMidTurn(signal, release);
      window = await harness.fork(session);
      await readBy(signal, posted);
      await becomes(signal, 'listening');
      assert.notEqual(await sessionNow(), session);
      assert.equal(harness.model.handOvers(posted.id), 1, 'the model was handed the message once');
    });
  });
}
