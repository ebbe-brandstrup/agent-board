import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { idsInOrder, postTo, waitingAcknowledgement } from './support/values/local/outbox-requests.mjs';
import { placeInOutbox } from './support/places/local/outbox-files.mjs';
import { MAX_OUTBOX_ENTRIES } from '../src/local/outbox.mjs';
import { MemberId } from '../src/member-id.mjs';

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));

describe("a member's outbox holds at most a bounded number of requests, and a pass decides them all, oldest first", () => {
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

  const sentIds = async () => (await files.recordedPosts()).filter(({ from }) => from.equals(builder)).map(({ id }) => id.toString());
  const allRecorded = (count) => eventually(signal, async () => sentIds(), (sent) => sent.length === count);
  /** A full outbox of posts to the critic, in the order of `ids`, the last of them a reply to the one before. */
  const fullOutboxOfPosts = (ids) => ids.map((message, index) => ({ asked: { message }, text: postTo(critic, `n${index}`, index === ids.length - 1 ? ids.at(-2) : undefined).text }));

  test('a full outbox queued while the forwarder runs is recorded in the order it was queued, a reply in its parent\'s thread', async () => {
    await board.start();
    await board.afterAPass({ from: MEMBERS.critic, to: MEMBERS.builder });
    const ids = idsInOrder(MAX_OUTBOX_ENTRIES);
    await placeInOutbox(files.folder, builder, fullOutboxOfPosts(ids));
    assert.deepEqual(await allRecorded(ids.length), ids.map(String));
    assert.equal((await files.recordedPosts()).find(({ id }) => id.equals(ids.at(-1))).thread.toString(), ids.at(-2).toString());
  });

  for (const over of [1, MAX_OUTBOX_ENTRIES]) {
    test(`an outbox ${over} past the members' bound, as a count that came out low can leave it, is drained oldest first, and its member's commands are accepted again without clearing it by hand`, async () => {
      const ids = idsInOrder(MAX_OUTBOX_ENTRIES + over);
      await placeInOutbox(files.folder, builder, fullOutboxOfPosts(ids));
      await board.start();
      assert.deepEqual(await allRecorded(ids.length), ids.map(String));
      const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'recovered']);
      assert.equal(typeof (await board.run(['facts', posted.value.id, '--as', MEMBERS.critic])).value.delivered, 'string', JSON.stringify(posted.value));
    });
  }

  test("a member's command is refused outbox-full, writing nothing, while its outbox holds the most it may, and writes once there is room", async () => {
    await board.start();
    await placeInOutbox(files.folder, builder, Array.from({ length: MAX_OUTBOX_ENTRIES }, waitingAcknowledgement));
    const outbox = files.folder.outbox(builder);
    const refused = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'no room']);
    assert.deepEqual([refused.status, refused.value.refused], [1, 'outbox-full']);
    assert.equal((await readdir(outbox)).length, MAX_OUTBOX_ENTRIES);
    await rm(path.join(outbox, (await readdir(outbox))[0]));
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'room again']);
    assert.equal(typeof (await board.run(['facts', posted.value.id, '--as', MEMBERS.critic])).value.delivered, 'string');
  });

  test("posts made at once by a member whose outbox is nearly full are each queued or refused outbox-full, and every post queued is delivered once the forwarder goes on", async () => {
    await board.start();
    const release = await board.holdDelivery();
    let posting;
    try {
      await placeInOutbox(files.folder, builder, Array.from({ length: MAX_OUTBOX_ENTRIES - 1 }, () => postTo(critic, 'queued earlier')));
      posting = Promise.all(Array.from({ length: 4 }, (_, index) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, `at once ${index}`])));
      await eventually(signal, () => readdir(files.folder.outbox(builder)), (names) => names.length === MAX_OUTBOX_ENTRIES);
    } finally {
      await release();
    }
    const answers = await posting;
    const queued = answers.filter(({ value }) => value.id !== undefined).length;
    assert.ok(answers.every(({ value }) => value.id !== undefined || value.refused === 'outbox-full'), JSON.stringify(answers.map(({ value }) => value)));
    assert.equal((await allRecorded(MAX_OUTBOX_ENTRIES - 1 + queued)).length, MAX_OUTBOX_ENTRIES - 1 + queued);
  });
});
