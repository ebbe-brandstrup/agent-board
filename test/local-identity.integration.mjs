import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MEANING_OF_ABSENCE } from '../src/records.mjs';
import { access, mkdir, readdir, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { temporaryNameFor } from '../src/local/files.mjs';
import { firstRecordFile } from '../src/local/owned-record.mjs';
import { ASKS, acknowledgeRequest, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { serialiseMemberRecord } from '../src/member-record.mjs';
import { timeText } from '../src/time-forms.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';

/** Instants a fixture takes from, so none of them is read from a clock: one long past, whatever the board's time, and one far ahead of it. */
const LONG_AGO_MS = 1_000;
const FAR_AHEAD_MS = 4_102_444_800_000;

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

  for (const [command, args] of [['heartbeat', []], ['posts', ['--from', MEMBERS.builder]]]) {
    test(`a member's next command, ${command} among them, removes its settled and refused requests from its outbox`, async () => {
      const delivered = { message: BoardId.fresh(systemClock) };
      const refused = { message: BoardId.fresh(systemClock) };
      await files.writeToOutbox(builder, delivered, serialiseRequest(postRequest({ to: critic, text: 'left behind' })));
      await files.writeToOutbox(builder, refused, JSON.stringify({ kind: 'post', to: MEMBERS.outsider, text: 'not granted' }));
      await board.start();
      assert.equal((await board.run(['listen', '--as', MEMBERS.critic])).value.id, delivered.message.toString());
      await board.afterAPass({ from: MEMBERS.critic, to: MEMBERS.orchestrator });
      assert.equal((await files.outboxFiles(builder)).length, 2);
      assert.equal((await board.run([command, '--as', MEMBERS.builder, ...args])).status, 0);
      assert.deepEqual(await files.outboxFiles(builder), []);
      const askedAgain = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, '--id', refused.message.toString(), 'asked again']);
      assert.equal(askedAgain.value.refused, 'not-granted');
    });
  }

  test('a second forwarder on the same board is refused as forwarder-running while the first is live', async () => {
    await board.start();
    const { status, stdout } = await board.runText(['forward']);
    const [first, ...more] = stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual([status, first.refused, more], [1, 'forwarder-running', []]);
  });

  test('a forwarder stopped with SIGTERM says so, lets its lease go, and a post is then answered queued at once', async () => {
    await board.start();
    const lines = board.forwarderLinesReader();
    await board.stop();
    assert.deepEqual((await lines()).at(-1), { stopped: board.folder });
    assert.deepEqual(await liveForwarderRecords(files.folder.forwarders), []);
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

    test("an acknowledgement in an outbox, and a record in a state folder, the member's user does not own are not heard, and the acknowledgement waits in its outbox unrefused", async () => {
      await board.grant({ members: { ...GRANTS.members, [MEMBERS.critic]: { ...GRANTS.members[MEMBERS.critic], user: 'root' } } });
      await board.start();
      const { value } = await post('for the critic');
      await placedInFoldersNotTheMembers([
        [files.folder.outbox(critic), requestFileName({ message: BoardId.parse(value.id), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) }), serialiseRequest(acknowledgeRequest())],
        [path.dirname(firstRecordFile(files.folder.memberRecord(critic))), path.basename(firstRecordFile(files.folder.memberRecord(critic))), serialiseMemberRecord({ session: 'the-session', until: timeText(FAR_AHEAD_MS), turn: 'out' })],
      ]);
      assert.deepEqual(await board.run(['present', MEMBERS.critic]), { status: 0, value: { present: false, means: MEANING_OF_ABSENCE } });
      await board.afterAPass({ from: MEMBERS.builder, to: MEMBERS.orchestrator });
      assert.deepEqual((await board.forwarderLines()).filter(({ pass }) => pass?.acknowledged > 0 || pass?.refused > 0), []);
      assert.equal((await listen(300)).value.refused, 'not-granted');
      assert.equal((await files.outboxFiles(critic)).length, 1);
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

    test("post as another member, run by a user that member's entry does not name, is refused before any folder of that member is made, and the member then posts", async () => {
      const run = () => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'not mine']);
      await board.grant(withBuilderUser('root'));
      await board.start();
      const { status, value } = await run();
      assert.deepEqual([status, value.refused], [1, 'not-granted']);
      assert.match(value.why, /"root"/);
      assert.equal(await exists(path.dirname(files.folder.outbox(builder))), false, 'the member has no folder');
      await board.grant(withBuilderUser(userInfo().username));
      const posted = await run();
      assert.equal(posted.status, 0, JSON.stringify(posted.value));
      assert.equal(typeof (await board.run(['facts', posted.value.id, '--as', MEMBERS.critic])).value.delivered, 'string');
    });

    test('a user this machine does not have is refused as bad-grants', async () => {
      await board.grant(withBuilderUser('no-such-user-here-x9'));
      await board.start();
      const { value } = await post('anyone');
      assert.equal(value.refused, 'bad-grants');
    });
  });
});
