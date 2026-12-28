import { describe, test, beforeEach, afterEach, WATCHDOG_MS } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod, readdir } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { allInTurn } from './support/places/run-board.mjs';
import { MAX_REQUEST_BYTES, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { MEANING_OF_ABSENCE, meaningOfState } from '../src/records.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { takeForwarderLease } from '../src/local/forwarder-record.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { virtualClock } from './support/values/clock.mjs';

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));

describe("a member's file that the forwarder or another member cannot read", () => {
  let board;
  let files;
  let locked;
  let signal;
  beforeEach(async (t) => {
    signal = t.signal;
    board = await newLocalBoard({ leases: { presence: 10 * WATCHDOG_MS } });
    files = boardFiles(board.folder, signal);
    await board.grant(GRANTS);
    locked = [];
  });
  const unlockWhereItIs = (where) => chmod(where, 0o755).catch((error) => assert.equal(error.code, 'ENOENT', 'a locked file is gone only where its member tidied it away'));
  afterEach(() => allInTurn([...locked.map((where) => () => unlockWhereItIs(where)), board.close]));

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
    assert.deepEqual(await board.run(['present', MEMBERS.critic]), { status: 0, value: { present: false, means: MEANING_OF_ABSENCE } });
    assert.deepEqual(await board.run(['state', MEMBERS.critic]), { status: 0, value: { state: 'deaf', means: meaningOfState('deaf') } });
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

describe("the board's own records that a command cannot read", () => {
  let board;
  let files;
  let locked;
  beforeEach(async (t) => {
    board = await newLocalBoard();
    files = boardFiles(board.folder, t.signal);
    await board.grant(GRANTS);
    locked = [];
  });
  afterEach(() => allInTurn([...locked.map((where) => () => chmod(where, 0o755)), board.close]));
  const lock = async (where) => {
    await chmod(where, 0o000);
    locked.push(where);
  };
  const refusedNaming = (answer, where) => {
    assert.deepEqual([answer.status, answer.value.refused], [1, 'bad-record'], JSON.stringify(answer));
    assert.ok(answer.value.why?.includes(where), `the refusal names ${where}: ${answer.value.why}`);
  };

  test('a post on a board whose forwarder lease cannot be read is refused bad-record naming the lease, not answered queued', async () => {
    await board.allowForwarders();
    await takeForwarderLease(files.folder, { holder: 'the-owners', length: 60_000, pid: '1' }, { clock: virtualClock(msOfTime('2100-01-01T00:00:00.000Z')) });
    await lock(files.folder.forwarderLease);
    refusedNaming(await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'with the lease unreadable']), files.folder.forwarderLease);
  });

  test("a read of the views whose publication mark cannot be read is refused bad-record naming the mark, not answered as an empty board", async () => {
    await board.start();
    const { value: posted } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'published']);
    await files.published();
    await board.stop();
    await lock(files.folder.views.mark);
    refusedNaming(await board.run(['facts', posted.id, '--as', MEMBERS.critic]), files.folder.views.mark);
  });

  for (const [command, args] of [
    ['post', ['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'with the mark unreadable']],
    ['listen', ['listen', '--as', MEMBERS.critic]],
  ]) {
    test(`a ${command} on a board whose publication mark cannot be read is refused bad-record naming the mark, not left waiting`, async () => {
      await board.start();
      await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'published']);
      await files.published();
      await board.stop();
      await lock(files.folder.views.mark);
      refusedNaming(await board.run(args), files.folder.views.mark);
    });
  }

  test("a read of the views whose page cannot be read is refused bad-record naming the page, not answered without it", async () => {
    await board.start();
    await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'on a page']);
    await files.published();
    await board.stop();
    const source = files.folder.views.source({ records: 'posts', of: 'sender', member: builder });
    const [page] = (await readdir(source)).filter((name) => !name.startsWith('.'));
    await lock(path.join(source, page));
    refusedNaming(await board.run(['posts', '--as', MEMBERS.critic, '--from', MEMBERS.builder]), path.join(source, page));
  });
});
