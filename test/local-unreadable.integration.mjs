import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { MAX_REQUEST_BYTES, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemClock } from '../src/system-clock.mjs';

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));

describe("a member's file that the forwarder or another member cannot read", () => {
  let board;
  let files;
  let locked;
  let signal;
  beforeEach(async (t) => {
    signal = t.signal;
    board = await newLocalBoard();
    files = boardFiles(board.folder, signal);
    await board.grant(GRANTS);
    locked = [];
  });
  afterEach(async () => {
    try {
      for (const where of locked) await chmod(where, 0o755).catch((error) => assert.equal(error.code, 'ENOENT', 'a locked file is gone only where its member tidied it away'));
    } finally {
      await board.close();
    }
  });

  const lock = async (where) => {
    await chmod(where, 0o000);
    locked.push(where);
  };
  const delivered = async (from, to) => {
    const { value } = await board.run(['post', '--from', from, '--to', to, `from ${from}`]);
    return typeof (await board.run(['facts', value.id, '--as', to])).value.delivered === 'string';
  };
  /** What the member is told when it posts again under the id of the request it placed, once a forwarder pass has looked at that request. */
  const toldWhenAskedAgain = async (asked) => {
    await board.afterAPass({ from: MEMBERS.critic, to: MEMBERS.orchestrator });
    return (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, '--id', asked.message.toString(), 'asked again'])).value;
  };
  const stillForwarding = async () => {
    assert.ok(await delivered(MEMBERS.critic, MEMBERS.builder), 'another member is still forwarded for');
    assert.ok(await delivered(MEMBERS.builder, MEMBERS.critic), 'the member itself is still forwarded for');
  };

  const unreadable = {
    'locked by its member': async (asked) => {
      await files.writeToOutbox(builder, asked, serialiseRequest(postRequest({ to: critic, text: 'unreadable' })));
      await lock(path.join(files.folder.outbox(builder), requestFileName(asked)));
    },
    'that parses but is larger than any request': (asked) => files.writeToOutbox(builder, asked, serialiseRequest(postRequest({ to: critic, text: 'padded' })) + ' '.repeat(MAX_REQUEST_BYTES)),
  };
  for (const [how, make] of Object.entries(unreadable)) {
    test(`a post request ${how} is refused to its member as bad-record, and the forwarder goes on for every member`, async () => {
      const asked = { message: BoardId.fresh(systemClock) };
      await make(asked);
      await board.start();
      assert.equal((await toldWhenAskedAgain(asked)).refused, 'bad-record');
      await stillForwarding();
    });
  }

  test("a member whose record cannot be read is answered as not present, and deaf, to any member asking", async () => {
    await board.start();
    assert.equal((await board.run(['heartbeat', '--as', MEMBERS.critic])).status, 0);
    assert.deepEqual(await board.run(['present', MEMBERS.critic]), { status: 0, value: { present: true } });
    await lock(files.folder.memberRecord(critic));
    assert.deepEqual(await board.run(['present', MEMBERS.critic]), { status: 0, value: { present: false } });
    assert.deepEqual(await board.run(['state', MEMBERS.critic]), { status: 0, value: { state: 'deaf' } });
  });

  for (const [what, folderOf] of [['outbox', (member) => files.folder.outbox(member)], ['folder', (member) => path.dirname(files.folder.outbox(member))]]) {
    test(`a member's ${what} that cannot be listed is passed over, and the forwarder goes on for every other member`, async () => {
      await files.writeToOutbox(critic, { message: BoardId.fresh(systemClock) }, serialiseRequest(postRequest({ to: builder, text: 'behind a locked folder' })));
      await lock(folderOf(critic));
      await board.start();
      assert.ok(await delivered(MEMBERS.builder, MEMBERS.critic), 'another member is still forwarded for');
    });
  }
});
