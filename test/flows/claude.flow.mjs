import { describe, before, after, casesInOrder, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { newLocalBoard } from '../support/places/local/board-factory.mjs';
import { installedHarness, startRealHarness } from '../support/places/real-harness/real-harness.mjs';
import { scratchFolders } from '../support/places/scratch.mjs';
import { allInTurn } from '../support/places/run-board.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';
import { holdUntil } from '../support/values/scripted-model/script.mjs';

const { builder, critic } = MEMBERS;
const installed = installedHarness('claude');
const newScratch = scratchFolders('board-claude-flow-');

/** The undeliverable lease, short so a message no session can reach gets its fact within a case. */
const UNDELIVERABLE_MS = 2000;

describe('Claude Code, run for real against the scripted model, wakes, hands over and reads through each way a session ends and is taken up', { skip: installed.leftOut }, () => {
  let board;
  let claude;
  let root;
  let window;
  let session;
  before(async () => {
    board = await newLocalBoard({ leases: { undeliverable: UNDELIVERABLE_MS } });
    await board.grant(GRANTS);
    await board.start();
    root = await newScratch();
    claude = await startRealHarness('claude', { program: installed.program, root, member: critic, boardEnvironment: board.envOf(), boardFolder: board.folder });
  });
  after(() => allInTurn([() => claude?.close(), () => board?.close()]));
  const test = casesInOrder();

  const post = async (text) => (await board.run(['post', '--from', builder, '--to', critic, text])).value;
  const factsOf = async ({ id }) => (await board.run(['facts', id, '--as', builder])).value;
  const stateNow = async () => (await board.run(['state', critic])).value.state;
  const sessionNow = async () => (await board.memberRecord(critic))?.session;
  const becomes = (signal, state) => eventually(signal, stateNow, (now) => now === state, `${critic} is ${state}`);
  const readBy = (signal, posted) => eventually(signal, () => factsOf(posted), ({ read }) => read !== undefined, `message ${posted.id} is read`);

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
    await eventually(signal, () => factsOf(posted), ({ delivered }) => delivered !== undefined, `message ${posted.id} is delivered`);
    return { posted, release: () => writeFile(released, '') };
  };

  test('a session starts and listens; a message posted while it is idle wakes it, and is read and answered', async ({ signal }) => {
    window = await claude.start();
    await becomes(signal, 'listening');
    const posted = await post('idle wake');
    const facts = await eventually(signal, () => factsOf(posted), ({ answered }) => answered !== undefined, `message ${posted.id} is answered`);
    assert.ok(facts.read <= facts.answered, `read ${facts.read} before answered ${facts.answered}`);
    await becomes(signal, 'listening');
    session = await sessionNow();
    assert.ok(session, 'the member record names the session');
  });

  test('a message posted mid-turn is read, and the session listens again once the turn ends', async ({ signal }) => {
    const { posted, release } = await handedInAHeldTurn(signal, 'busy wake');
    await release();
    await readBy(signal, posted);
    await becomes(signal, 'listening');
  });

  test('compaction keeps the run, so a message handed before it is not handed again, and is read after it', async ({ signal }) => {
    const { posted, release } = await handedInAHeldTurn(signal, 'before compaction');
    await claude.compact(window);
    await eventually(signal, () => window.screen(), (shown) => /Compacted/i.test(shown), 'the window shows the session compacted');
    await readBy(signal, posted);
    assert.equal(await sessionNow(), session);
    await release();
    await becomes(signal, 'listening');
    assert.equal(claude.model.handOvers(posted.id), 1, 'the session was handed the message once, by the run compaction kept');
  });

  test('the harness killed outright leaves its member offline and a post to it undeliverable offline, and the resumed session reads that and what its killed run was handed and never read', async ({ signal }) => {
    const handed = await handedInAHeldTurn(signal, 'before the kill');
    process.kill(window.pid, 'SIGKILL');
    await handed.release();
    await becomes(signal, 'offline');
    const posted = await post('while killed');
    const { undeliverable } = await eventually(signal, () => factsOf(posted), (facts) => facts.undeliverable !== undefined, `message ${posted.id} is undeliverable`);
    assert.equal(undeliverable.state, 'offline');
    window = await claude.resume(session);
    await readBy(signal, handed.posted);
    await readBy(signal, posted);
    assert.equal(await sessionNow(), session);
  });

  test('a session that exits mid-turn records its harness ended and leaves its member offline, and continuing it reads what it was handed and never read', async ({ signal }) => {
    await becomes(signal, 'listening');
    const { posted, release } = await handedInAHeldTurn(signal, 'before the exit');
    await claude.exit(window);
    await release();
    await becomes(signal, 'offline');
    assert.ok((await board.memberRecord(critic)).ended, 'the record names when its harness ended');
    window = await claude.continue();
    await readBy(signal, posted);
    assert.equal(await sessionNow(), session);
  });

  test('a session forked from one that exited mid-turn is a new session, which reads what the one it forked was handed and never read', async ({ signal }) => {
    await becomes(signal, 'listening');
    const { posted, release } = await handedInAHeldTurn(signal, 'before the fork');
    await claude.exit(window);
    await release();
    await becomes(signal, 'offline');
    window = await claude.fork(session);
    await readBy(signal, posted);
    assert.notEqual(await sessionNow(), session);
  });
});
