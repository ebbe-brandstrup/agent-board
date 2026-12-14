import { describe, test, beforeEach, afterEach, eventually } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { boardFiles } from './local/board-files.mjs';
import { idsInOrder, placeInOutbox, postTo, waitingAcknowledgement } from './local/outbox-files.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { MAX_OUTBOX_ENTRIES, readOutbox } from '../src/local/outbox.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { postRequest, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemTiming } from './clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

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

  test('one pass of `board forward` decides every request of a full outbox', async () => {
    const ids = idsInOrder(MAX_OUTBOX_ENTRIES);
    await placeInOutbox(files.folder, builder, fullOutboxOfPosts(ids));
    await board.allowForwarders();
    assert.equal((await board.runText(['forward'])).status, 0);
    assert.deepEqual(await sentIds(), ids.map(String));
  });

  for (const over of [1, MAX_OUTBOX_ENTRIES]) {
    test(`an outbox ${over} past the members' bound, as a count that came out low can leave it, is drained oldest first, and its member's commands are accepted again without clearing it by hand`, async () => {
      const ids = idsInOrder(MAX_OUTBOX_ENTRIES + over);
      await placeInOutbox(files.folder, builder, fullOutboxOfPosts(ids));
      await board.start();
      assert.deepEqual(await allRecorded(ids.length), ids.map(String));
      await files.published();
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

  /**
   * Makes `count` posts from the builder to the critic at once while delivery is held, once the
   * outbox holds `held` posts, lets delivery go on once every post is accounted for, as answered or
   * as a request in the outbox, and gives each post's answer. A queued post is not answered while
   * delivery is held, so it is counted by its request; a refused one by its answer.
   */
  const postedAtOnce = async (held, count) => {
    await board.start();
    const release = await board.holdDelivery();
    let posting;
    try {
      await placeInOutbox(files.folder, builder, Array.from({ length: held }, () => postTo(critic, 'queued earlier')));
      let answered = 0;
      posting = Promise.all(Array.from({ length: count }, (_, index) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, `at once ${index}`])
        .finally(() => { answered += 1; })));
      const accountedFor = async () => answered + (await readOutbox(files.folder.outbox(builder))).names.length - held;
      await eventually(signal, accountedFor, (posts) => posts >= count, 'every post is answered or a request in the outbox');
    } finally {
      await release();
    }
    return (await posting).map(({ value }) => value);
  };

  test('posts made at once that a nearly full outbox has room for, even with each of the others counted under its temporary and its name at once, are each queued, and each is delivered once the forwarder goes on', async () => {
    const [posts, room] = [4, 8];
    const answers = await postedAtOnce(MAX_OUTBOX_ENTRIES - room, posts);
    assert.ok(answers.every(({ id, refused }) => typeof id === 'string' && refused === undefined), JSON.stringify(answers));
    assert.equal((await allRecorded(MAX_OUTBOX_ENTRIES - room + posts)).length, MAX_OUTBOX_ENTRIES - room + posts);
  });

  test('posts made at once that a nearly full outbox has room for only while none is counted under both its temporary and its name are each queued or refused outbox-full, the first counted queued, and every post queued is delivered once the forwarder goes on', async () => {
    const posts = 4;
    const answers = await postedAtOnce(MAX_OUTBOX_ENTRIES - posts, posts);
    const queued = answers.filter(({ id }) => id !== undefined).length;
    assert.ok(answers.every(({ id, refused }) => id !== undefined || refused === 'outbox-full'), JSON.stringify(answers));
    assert.ok(queued >= 1, `the first post counted finds the outbox within its bound: ${JSON.stringify(answers)}`);
    assert.equal((await allRecorded(MAX_OUTBOX_ENTRIES - posts + queued)).length, MAX_OUTBOX_ENTRIES - posts + queued);
  });
});

describe('one pass decides the requests of every member in one transaction', () => {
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

  /** The record the forwarder opens, with each of its calls to decide noted as the call and how many decisions it was given. */
  const recordNotingDecisions = (calls) => (file) => {
    const record = openRecordForWriting(file, { clock: systemTiming.clock });
    return {
      ...record,
      decideAll: (chooses) => (calls.push({ decideAll: chooses.length }), record.decideAll(chooses)),
      decide: (choose) => (calls.push({ decide: 1 }), record.decide(choose)),
    };
  };

  test("a pass over several members' requests commits their decisions together", async () => {
    const between = [[builder, critic], [builder, critic], [critic, builder]];
    for (const [from, to] of between) await files.writeToOutbox(from, { message: BoardId.fresh(systemClock) }, serialiseRequest(postRequest({ to, text: 'together' })));
    const calls = [];
    await board.allowForwarders();
    const line = await runForwarder(board.folder, { emit: () => {}, timing: systemTiming, openRecord: recordNotingDecisions(calls) });
    assert.deepEqual(line, { pass: { recorded: between.length, acknowledged: 0, refused: 0 } });
    assert.deepEqual(calls, [{ decideAll: between.length }]);
  });
});
