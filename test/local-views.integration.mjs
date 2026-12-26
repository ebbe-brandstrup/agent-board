import { describe, test, beforeEach, afterEach, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { startForwarderStoppingBeforeTheMark, startStoppedReader } from './support/places/local/stopped-reader.mjs';
import { isStopped, startWatched } from './support/places/run-board.mjs';
import { commandPath } from './support/places/commands.mjs';
import { MemberId } from '../src/member-id.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { readForwarderLease } from '../src/local/forwarder-record.mjs';

/** What a started `board` command answered on its standard output, once it has exited. */
async function answerOf(started) {
  const chunks = [];
  started.child.stdout.on('data', (chunk) => chunks.push(chunk));
  await started.exited;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

describe("the local board's published views, which members read in place of the record", () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard({ leases: { forwarder: 60_000 } });
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  const post = (text) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text]);
  const views = () => path.join(board.folder, 'views');

  test('a member paused while it reads holds back no delivery', async (t) => {
    await board.start();
    const { value: before } = await post('before the reader stops');
    await boardFiles(board.folder, t.signal).published();
    const reader = await startStoppedReader(board, ['facts', before.id, '--as', MEMBERS.critic]);
    try {
      await eventually(t.signal, () => isStopped(reader.pid), Boolean, 'the reader stops inside its read of the board');
      const { value: during } = await settles(t.signal, post('while the reader is stopped'), 'a post answered while a reader is stopped inside its read');
      assert.deepEqual([typeof during.thread, during.queued], ['string', undefined], 'the post is answered recorded, not queued');
      const { value: facts } = await board.run(['facts', during.id, '--as', MEMBERS.critic]);
      assert.equal(typeof facts.delivered, 'string');
    } finally {
      reader.kill('SIGCONT');
      await reader.stop();
    }
  });

  test("a post is answered recorded only once every member's views show it: not while its publication is held before the mark", async (t) => {
    await board.allowForwarders();
    const forwarder = await startForwarderStoppingBeforeTheMark(board);
    await eventually(t.signal, () => readForwarderLease(boardFolder(board.folder)), (lease) => lease?.pid === String(forwarder.pid), 'the forwarder that stops before the mark holds the lease, so the post starts no other');
    const posting = await startWatched(process.execPath, [commandPath('board'), 'post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'shown to every member'], { env: board.envOf(), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await eventually(t.signal, () => isStopped(forwarder.pid), Boolean, 'the forwarder stops as it is about to move the mark');
      const [link] = await readdir(path.join(views(), 'messages'));
      const id = link.split('.')[0];
      const critic = MemberId.parse(MEMBERS.critic);
      assert.deepEqual(await readdir(path.join(views(), 'members', ...critic.toPath(), '.heads')), ['1'], "the critic's head for the commit is written");
      const { value: shown } = await board.run(['show', id, '--as', MEMBERS.builder]);
      assert.deepEqual([shown.refused, posting.child.exitCode], ['unknown-message', null], 'while the mark does not cover the post, no member is shown it and its post is not answered');
      forwarder.kill('SIGCONT');
      const answer = await settles(t.signal, answerOf(posting), 'the post is answered once the mark moves');
      assert.deepEqual([answer.id, typeof answer.thread], [id, 'string'], 'the post is answered recorded');
      const { value: facts } = await board.run(['facts', id, '--as', MEMBERS.critic]);
      assert.equal(typeof facts.delivered, 'string', 'the recipient is shown the post delivered');
    } finally {
      forwarder.kill('SIGCONT');
      await forwarder.stop();
      await posting.stop();
    }
  });
});

describe('a view below the mark that is lost or damaged, which the forwarder publishes again from the record', () => {
  let board;
  let views;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    views = boardFolder(board.folder).views;
  });
  afterEach(() => board.close());

  const post = async (text) => (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value;
  const critic = MemberId.parse(MEMBERS.critic);
  const builder = MemberId.parse(MEMBERS.builder);
  const namesIn = (folder) => readdir(folder).catch(() => []);
  /** The file the owned view at `place` holds its current version in. */
  const versionFileOf = async (place) => {
    const [version] = (await namesIn(place)).filter((name) => /^\d+$/.test(name));
    const [file] = (await namesIn(path.join(place, version))).filter((name) => name.endsWith('.json'));
    return path.join(place, version, file);
  };
  /** What a listen as the critic hands over within a moment: the message's id, or undefined for none or a refusal. */
  const listened = async () => (await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '1000'])).value?.id;

  test("a message whose links are lost is published again, so a listen hands it over before the critic's later message, and its facts show it delivered", async (t) => {
    const first = await post('its links are lost');
    const second = await post('after it');
    for (const name of await namesIn(views.links)) if (name.startsWith(first.id)) await rm(path.join(views.links, name));
    assert.equal((await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '60000'])).value?.id, first.id);
    assert.equal(await listened(), second.id);
    await eventually(t.signal, async () => (await board.run(['facts', first.id, '--as', MEMBERS.critic])).value.delivered, (delivered) => typeof delivered === 'string', 'the first message is shown delivered');
  });

  test('a damaged publication mark is published again, so members read the board again and a post made after it is delivered', async (t) => {
    const first = await post('before the mark is damaged');
    await writeFile(await versionFileOf(views.mark), 'garbage');
    await eventually(t.signal, listened, (id) => id === first.id, 'a listen as the critic hands over the message posted before the mark was damaged');
    const after = await post('after the mark is damaged');
    assert.deepEqual([typeof after.thread, after.queued], ['string', undefined], JSON.stringify(after));
    assert.equal(await listened(), after.id);
  });

  for (const [damage, done] of [
    ['lost', (file) => rm(file)],
    ['damaged', (file) => writeFile(file, 'garbage')],
  ]) {
    test(`a member's head that is ${damage} is published again, so a listen hands over the message it lists`, async (t) => {
      const first = await post(`the critic's head is ${damage}`);
      for (const name of await namesIn(views.heads(critic))) await done(path.join(views.heads(critic), name));
      await eventually(t.signal, listened, (id) => id === first.id, 'a listen as the critic hands over the message');
    });

    test(`a page that is ${damage} is published again, so a member's history holds every post`, async (t) => {
      await post(`the builder's page is ${damage}`);
      const source = views.source({ records: 'posts', of: 'sender', member: builder });
      for (const name of await namesIn(source)) await (damage === 'lost' ? rm(path.join(source, name), { recursive: true }) : done(await versionFileOf(path.join(source, name))));
      const history = async () => (await board.run(['posts', '--as', MEMBERS.critic, '--from', MEMBERS.builder])).value.posts?.map(({ text }) => text);
      await eventually(t.signal, history, (texts) => texts?.length === 1, "the builder's history holds its post");
    });
  }
});

describe('a board whose publication mark is damaged while no forwarder can run', () => {
  let board;
  let views;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    views = boardFolder(board.folder).views;
  });
  afterEach(() => board.close());

  const namesIn = (folder) => readdir(folder).catch(() => []);
  const versionFileOf = async (place) => {
    const [version] = (await namesIn(place)).filter((name) => /^\d+$/.test(name));
    const [file] = (await namesIn(path.join(place, version))).filter((name) => name.endsWith('.json'));
    return path.join(place, version, file);
  };

  test("still takes a post, a read and a listen: each writes its request or waits, none is refused, and a forwarder decides them once one runs", async (t) => {
    await board.start();
    const { value: first } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'before the mark is damaged']);
    await board.stop();
    await writeFile(await versionFileOf(views.mark), 'garbage');
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'while the mark is damaged']);
    const read = await board.run(['read', first.id, '--as', MEMBERS.critic]);
    const listened = await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '500']);
    assert.deepEqual(
      [posted.status, posted.value.queued, read.status, read.value.queued, listened.status, listened.value.refused],
      [0, 'no-forwarder', 0, 'no-forwarder', 0, undefined],
      JSON.stringify([posted, read, listened]),
    );
    await board.start();
    await eventually(t.signal, async () => (await board.run(['facts', posted.value.id, '--as', MEMBERS.critic])).value, (facts) => typeof facts?.delivered === 'string', 'the post made while the mark was damaged is delivered');
    await eventually(t.signal, async () => (await board.run(['facts', first.id, '--as', MEMBERS.critic])).value, (facts) => typeof facts?.read === 'string', 'the read asked for while the mark was damaged is recorded');
  });
});

describe("a member's read of a message its head lists, whose post's link is lost", () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  test('`board read` writes its request, answered queued with no forwarder, and the read is recorded once one runs', async (t) => {
    await board.start();
    const { value: posted } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'its link is lost']);
    await board.stop();
    await rm(path.join(boardFolder(board.folder).views.links, `${posted.id}.post`));
    const answer = await board.run(['read', posted.id, '--as', MEMBERS.critic]);
    assert.deepEqual([answer.status, answer.value.queued], [0, 'no-forwarder'], JSON.stringify(answer));
    await board.start();
    await eventually(t.signal, async () => (await board.run(['facts', posted.id, '--as', MEMBERS.critic])).value, (facts) => typeof facts?.read === 'string', 'the read is recorded');
  });

  for (const command of ['facts', 'show']) {
    test(`\`board ${command}\` is refused bad-record, not answered as a message the board does not hold`, async () => {
      await board.start();
      const { value: posted } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'its link is lost']);
      await board.stop();
      await rm(path.join(boardFolder(board.folder).views.links, `${posted.id}.post`));
      const answer = await board.run([command, posted.id, '--as', MEMBERS.critic]);
      assert.deepEqual([answer.status, answer.value.refused], [1, 'bad-record'], JSON.stringify(answer));
    });
  }

  test('`board inbox` is refused bad-record, not answered without the message, and `--unread` does not look at it once it was read', async () => {
    await board.start();
    const { value: posted } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'its link is lost']);
    const read = await board.run(['read', posted.id, '--as', MEMBERS.critic]);
    assert.deepEqual([read.status, read.value], [0, { read: posted.id }]);
    await board.stop();
    await rm(path.join(boardFolder(board.folder).views.links, `${posted.id}.post`));
    const whole = await board.run(['inbox', '--as', MEMBERS.critic]);
    assert.deepEqual([whole.status, whole.value.refused], [1, 'bad-record'], JSON.stringify(whole));
    const unread = await board.run(['inbox', '--as', MEMBERS.critic, '--unread']);
    assert.deepEqual([unread.status, unread.value.inbox], [0, []], JSON.stringify(unread));
  });
});
