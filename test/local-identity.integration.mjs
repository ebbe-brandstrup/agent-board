import { describe, test, beforeEach, afterEach, eventually } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { boardFiles } from './local/board-files.mjs';
import { forwarderRecord, readForwarderRecords, serialiseForwarderRecord } from '../src/local/forwarder-record.mjs';
import { temporaryNameFor } from '../src/local/files.mjs';
import { firstRecordFile } from '../src/local/owned-record.mjs';
import { writeInBoard } from '../src/local/board-folders.mjs';
import { ASKS, acknowledgeRequest, postRequest, readRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { serialiseMemberRecord } from '../src/member-record.mjs';
import { timeText } from '../src/time-forms.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { runCommand } from './run-board.mjs';
import { systemTiming } from './clock.mjs';
import { DEFAULT_LEASES } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';


/** Instants a fixture takes from, so none of them is read from a clock: one long past, whatever the board's time, and one far ahead of it. */
const LONG_AGO_MS = 1_000;
const FAR_AHEAD_MS = 4_102_444_800_000;

/** Runs `board-receive` with nothing on standard input, as a receiver started by hand runs. */
async function runReceiver(env, args) {
  const { status, stdout } = await runCommand('board-receive', args, env);
  return { status, value: JSON.parse(stdout) };
}

const builder = MemberId.parse(MEMBERS.builder);
const critic = MemberId.parse(MEMBERS.critic);
const session = SessionId.parse('s');

describe('the local board, whose records carry the identities they were given', () => {
  let board;
  let files;
  let signal;
  beforeEach(async (t) => {
    signal = t.signal;
    board = await newLocalBoard();
    files = boardFiles(board.folder, signal);
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  const post = (text, from = MEMBERS.builder) => board.run(['post', '--from', from, '--to', MEMBERS.critic, text]);
  const listen = (timeout) => board.run(['listen', '--as', MEMBERS.critic, '--timeout', String(timeout)]);
  const listenAll = async () => {
    const heard = [];
    for (;;) {
      const { value } = await listen(1500);
      if (value.none) return heard;
      heard.push(value);
    }
  };
  const postRequestText = (text) => serialiseRequest(postRequest({ to: critic, text }));

  test('a post request placed again after its post was recorded changes nothing a reader sees, whichever forwarder finds it', async () => {
    await board.start();
    const first = await post('first');
    const id = BoardId.parse(first.value.id);
    const { at } = (await files.recordedPosts())[0];
    await files.writeToOutbox(builder, { message: id }, postRequestText('second'));
    await board.stop();
    await board.start();
    assert.deepEqual((await listenAll()).map(({ text }) => text), ['first']);
    const { posts } = (await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value;
    assert.deepEqual(posts.map(({ id: postId, text, at: when }) => [postId, text, when]), [[id.toString(), 'first', at]]);
  });

  test('a read request for a message already read settles from the record, as the read already logged, while the forwarder is held', async () => {
    await board.start();
    const { value } = await post('read me');
    assert.equal((await board.run(['read', value.id, '--as', MEMBERS.critic])).status, 0);
    const read = (await board.run(['facts', value.id, '--as', MEMBERS.critic])).value.read;
    await files.writeToOutbox(critic, { message: BoardId.parse(value.id), fact: 'read', attempt: BoardId.fresh(systemClock) }, serialiseRequest(readRequest()));
    const release = await board.holdDelivery();
    try {
      assert.deepEqual(await board.run(['read', value.id, '--as', MEMBERS.critic]), { status: 0, value: { read: value.id } });
    } finally {
      await release();
    }
    assert.equal((await board.run(['facts', value.id, '--as', MEMBERS.critic])).value.read, read);
    assert.deepEqual(await files.outboxFiles(critic), []);
  });

  for (const [command, args] of [['heartbeat', []], ['posts', ['--from', MEMBERS.builder]]]) {
    test(`a member's next command, ${command} among them, removes its settled and refused requests from its outbox`, async () => {
      const delivered = { message: BoardId.fresh(systemClock) };
      const refused = { message: BoardId.fresh(systemClock) };
      await files.writeToOutbox(builder, delivered, serialiseRequest(postRequest({ to: critic, text: 'left behind' })));
      await files.writeToOutbox(builder, refused, JSON.stringify({ kind: 'post', to: MEMBERS.outsider, text: 'not granted' }));
      await board.start();
      await eventually(signal, async () => (await board.run(['facts', delivered.message.toString(), '--as', MEMBERS.critic])).value.delivered, Boolean);
      assert.equal((await files.refusalOf(builder, refused))?.code, 'not-granted');
      assert.equal((await files.outboxFiles(builder)).length, 2);
      assert.equal((await board.run([command, '--as', MEMBERS.builder, ...args])).status, 0);
      assert.deepEqual(await files.outboxFiles(builder), []);
    });
  }

  test('a read of a message already read settles from the board with no forwarder running', async () => {
    await board.start();
    const { value } = await post('read me');
    assert.equal((await board.run(['read', value.id, '--as', MEMBERS.critic])).status, 0);
    await board.stop();
    assert.deepEqual(await board.run(['read', value.id, '--as', MEMBERS.critic]), { status: 0, value: { read: value.id } });
  });

  test('a read and a post are decided as before while another grants table, one the board refuses, sits beside their own', async () => {
    await board.start();
    const { value } = await post('read me');
    await board.grant(['not a table'], 'broken');
    assert.deepEqual(await board.run(['read', value.id, '--as', MEMBERS.critic]), { status: 0, value: { read: value.id } });
    assert.equal((await post('still granted')).status, 0);
  });

  test('a refusal answers only the attempt it was written for, so a later attempt at the same read is decided afresh', async () => {
    await board.start();
    const { value } = await post('read me');
    const earlier = { message: BoardId.parse(value.id), fact: 'read', attempt: BoardId.fresh(systemClock) };
    await files.writeToOutbox(critic, earlier, serialiseRequest(readRequest()));
    await files.recordRefusal(critic, earlier, new BoardRefusal('bad-grants', 'an earlier attempt'));
    const release = await board.holdDelivery();
    const reading = board.run(['read', value.id, '--as', MEMBERS.critic]);
    await eventually(signal, () => files.outboxFiles(critic), (names) => names.some((name) => name !== requestFileName(earlier)), "the new attempt's read request is in the critic's outbox");
    await release();
    assert.deepEqual(await reading, { status: 0, value: { read: value.id } });
  });

  test('a second forwarder on the same board is refused as forwarder-running while the first is live', async () => {
    await board.start();
    const { status, stdout } = await board.runText(['forward']);
    const [first, ...more] = stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual([status, first.refused, more], [1, 'forwarder-running', []]);
  });

  test('a forwarder record past its expiry counts as no forwarder, and a forwarder starting then removes it', async () => {
    await chmod(files.folder.forwarders, 0o755);
    await writeInBoard(files.folder.root, path.join(files.folder.forwarders, 'gone.json'), serialiseForwarderRecord(forwarderRecord('gone', LONG_AGO_MS, DEFAULT_LEASES.forwarder)), systemTiming.clock.now);
    await chmod(files.folder.forwarders, 0o555);
    const waiting = await post('anyone?');
    assert.deepEqual([waiting.status, waiting.value.queued], [0, 'no-forwarder']);
    assert.equal((await files.outboxFiles(builder)).length, 1);
    await board.start();
    assert.equal((await post('after a takeover')).status, 0);
    assert.ok(!(await readdir(files.folder.forwarders)).includes('gone.json'));
  });

  test('a forwarder stopped with SIGTERM says so, removes its record, and a post is then answered queued at once', async () => {
    await board.start();
    const lines = board.forwarderLinesReader();
    await board.stop();
    assert.deepEqual((await lines()).at(-1), { stopped: board.folder });
    assert.deepEqual(await readForwarderRecords(files.folder.forwarders), []);
    const { value } = await post('anyone?');
    assert.deepEqual([value.queued, typeof value.id], ['no-forwarder', 'string']);
    assert.equal((await files.outboxFiles(builder)).length, 1, 'its request waits for a forwarder');
  });

  test("each folder's owner clears stale temporaries from crashed writes when it starts, and leaves a recent one", async () => {
    const old = temporaryNameFor('copy.json', LONG_AGO_MS);
    const recent = temporaryNameFor('copy.json', FAR_AHEAD_MS);
    for (const folder of [files.folder.root, files.folder.outbox(builder)]) {
      await mkdir(folder, { recursive: true });
      for (const name of [old, recent]) await writeFile(path.join(folder, name), '');
    }
    await board.start();
    assert.equal((await board.run(['heartbeat', '--as', MEMBERS.builder])).status, 0);
    for (const folder of [files.folder.root, files.folder.outbox(builder)]) {
      const names = await readdir(folder);
      assert.deepEqual([names.includes(old), names.includes(recent)], [false, true], folder);
    }
  });

  describe('where a member\'s grants name the operating-system user it runs as', () => {
    /** Places files in folders this user makes, which a member whose entry names another user does not own: the state a command refuses to make. */
    const placedInFoldersNotTheMembers = async (placed) => {
      for (const [folder, name, text] of placed) {
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, name), text);
      }
    };
    const withBuilderUser = (user) => ({ members: { ...GRANTS.members, [MEMBERS.builder]: { ...GRANTS.members[MEMBERS.builder], user } } });

    test("a post from an outbox its user owns is delivered", async () => {
      await board.grant(withBuilderUser(userInfo().username));
      await board.start();
      assert.equal((await post('mine')).status, 0);
    });

    test('a post from an outbox another user owns is refused as not-granted, saying why', async () => {
      await board.grant(withBuilderUser('root'));
      await board.start();
      const { status, value } = await post('not mine');
      assert.deepEqual([status, value.refused], [1, 'not-granted']);
      assert.match(value.why, /"root"/);
    });

    test("an acknowledgement in an outbox, and a record in a state folder, the member's user does not own are not heard, and the acknowledgement waits in its outbox unrefused", async () => {
      await board.grant({ members: { ...GRANTS.members, [MEMBERS.critic]: { ...GRANTS.members[MEMBERS.critic], user: 'root' } } });
      await board.start();
      const { value } = await post('for the critic');
      await placedInFoldersNotTheMembers([
        [files.folder.outbox(critic), requestFileName({ message: BoardId.parse(value.id), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) }), serialiseRequest(acknowledgeRequest())],
        [path.dirname(firstRecordFile(files.folder.memberRecord(critic))), path.basename(firstRecordFile(files.folder.memberRecord(critic))), serialiseMemberRecord({ session: 'the-session', until: timeText(FAR_AHEAD_MS), turn: 'out' })],
      ]);
      assert.deepEqual(await board.run(['present', MEMBERS.critic]), { status: 0, value: { present: false } });
      await board.afterAPass({ from: MEMBERS.builder, to: MEMBERS.orchestrator });
      assert.deepEqual((await board.forwarderLines()).filter(({ pass }) => pass?.acknowledged > 0 || pass?.refused > 0), []);
      assert.deepEqual(await files.unacknowledgedTo(critic), [value.id]);
      assert.equal((await listen(300)).value.refused, 'not-granted');
      assert.equal((await files.outboxFiles(critic)).length, 1);
    });

    test("a receiver armed in a state folder the member's user does not own is refused as not-granted, not taken for one a newer receiver displaced", async () => {
      await board.grant({ members: { ...GRANTS.members, [MEMBERS.critic]: { ...GRANTS.members[MEMBERS.critic], user: 'root' } } });
      await board.start();
      const { status, value } = await runReceiver(board.envOf(MEMBERS.critic), ['--as', MEMBERS.critic, '--harness', 'codex', '--session', 's', '--timeout', '2000']);
      assert.deepEqual([status, value.refused], [1, 'not-granted']);
    });

    test("a member's wake record is changed only by a process of the user its entry names: a wake, a release of hand-overs and a new run are refused as not-granted", async () => {
      await board.grant(withBuilderUser('root'));
      const port = board.port();
      const refused = (error) => error instanceof BoardRefusal && error.code === 'not-granted';
      await assert.rejects(port.commitWake(builder, { session, ids: [], at: FAR_AHEAD_MS }), refused);
      await assert.rejects(port.releaseHandOver(builder, { session, ids: [BoardId.fresh(systemClock)] }), refused);
      await assert.rejects(port.startRun(builder, session), refused);
    });

    const exists = (folder) => access(folder).then(() => true, () => false);

    for (const [command, run] of [
      ['post', () => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'not mine'])],
      ['heartbeat', () => board.run(['heartbeat', '--as', MEMBERS.builder])],
      ['receive', () => runReceiver(board.envOf(MEMBERS.builder), ['--as', MEMBERS.builder, '--harness', 'codex', '--session', 's', '--timeout', '500'])],
    ]) {
      test(`${command} as another member, run by a user that member's entry does not name, is refused before any folder of that member is made, and the member then ${command}s`, async () => {
        await board.grant(withBuilderUser('root'));
        await board.start();
        const { status, value } = await run();
        assert.deepEqual([status, value.refused], [1, 'not-granted']);
        assert.match(value.why, /"root"/);
        assert.equal(await exists(path.dirname(files.folder.outbox(builder))), false, 'the member has no folder');
        await board.grant(withBuilderUser(userInfo().username));
        assert.notEqual((await run()).value.refused, 'not-granted');
      });
    }

    for (const [command, args] of [
      ['post', ['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'not mine']],
      ['heartbeat', ['heartbeat', '--as', MEMBERS.builder]],
      ['listen', ['listen', '--as', MEMBERS.builder, '--timeout', '300']],
      ['read', ['read', BoardId.fresh(systemClock).toString(), '--as', MEMBERS.builder]],
      ['posts', ['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder]],
    ]) {
      test(`${command} as another member, run by a user that member's entry does not name, is refused before it touches the member's folders, leaving its decided requests and stale temporaries`, async () => {
        const decided = { message: BoardId.fresh(systemClock) };
        await files.writeToOutbox(builder, decided, serialiseRequest(postRequest({ to: critic, text: 'decided' })));
        await board.start();
        await eventually(signal, async () => (await board.run(['facts', decided.message.toString(), '--as', MEMBERS.critic])).value.delivered, Boolean);
        await board.grant(withBuilderUser('root'));
        const stale = temporaryNameFor('left.json', LONG_AGO_MS);
        await placedInFoldersNotTheMembers([[files.folder.outbox(builder), stale, ''], [files.folder.state(builder), stale, '']]);
        const before = [await readdir(files.folder.outbox(builder)), await readdir(files.folder.state(builder))];
        assert.ok(before[0].includes(requestFileName(decided)) && before.every((names) => names.includes(stale)));
        const { status, value } = await board.run(args);
        assert.deepEqual([status, value.refused], [1, 'not-granted']);
        assert.deepEqual([await readdir(files.folder.outbox(builder)), await readdir(files.folder.state(builder))], before);
      });
    }

    test('a user this machine does not have is refused as bad-grants', async () => {
      await board.grant(withBuilderUser('no-such-user-here-x9'));
      await board.start();
      const { value } = await post('anyone');
      assert.equal(value.refused, 'bad-grants');
    });
  });
});
