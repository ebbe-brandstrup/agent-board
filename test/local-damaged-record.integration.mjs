import { describe, test, beforeEach, afterEach, eventually, settles, WATCHDOG_MS } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, open, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { editedAsItIs, editedInRecord } from './support/places/local/damaged-record.mjs';
import { BoardId } from '../src/ids.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { readForwarderLease } from '../src/local/forwarder-record.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { isStandIn } from '../src/unreadable.mjs';

const { DatabaseSync } = await loadSqlite();
const editedSql = (file, sql) => {
  const database = new DatabaseSync(file);
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
};
/** Writes bytes no record holds over `length` bytes of `file` from `at`. */
const overwritten = async (file, at, length) => {
  const handle = await open(file, 'r+');
  try {
    await handle.write(Buffer.alloc(length, 0x5a), 0, length, at);
  } finally {
    await handle.close();
  }
};
/** Where a table's first page is in the record's file, and its length, in bytes. */
const rootPageOf = async (file, table) => {
  const database = new DatabaseSync(file);
  try {
    const { rootpage } = database.prepare('SELECT rootpage FROM sqlite_master WHERE name = ?').get(table);
    const { page_size: size } = database.prepare('PRAGMA page_size').get();
    return [(rootpage - 1) * size, size];
  } finally {
    database.close();
  }
};
const [orchestrator, builder, critic, studioCritic, recorder] = [MEMBERS.orchestrator, MEMBERS.builder, MEMBERS.critic, MEMBERS.studioCritic, RECORDER].map((id) => MemberId.parse(id));
/** Values, as SQL, that no board records as a commit or as a place in a history; the largest integer is one a JavaScript number does not hold. */
const NO_BOARDS_NUMBERS = ['-5', '1000000', '9223372036854775807', '2.5', "'SECRET'", "X'00FF'"];

/**
 * The leases of these cases' board and of the ports they ask it through. No case is about a lease
 * running out, so none does: a forwarder is replaced only where it ended, and a start is waited for
 * until the forwarder is up or has ended, however slow the machine.
 */
const LEASES = { forwarder: 10 * WATCHDOG_MS };

describe("damage to the board's record, or to a view of it, anywhere but a post's own text", () => {
  let board;
  let port;
  beforeEach(async () => {
    board = await newLocalBoard({ leases: LEASES });
    await board.grant(GRANTS);
    await board.grant(RECORDER_GRANTS, 'recorder');
    await board.start();
    port = newPort();
  });
  afterEach(async () => {
    await board?.close();
  });

  const newPort = () => board.port(timingOf(LEASES, systemClock));
  const posted = async (text, from = builder, to = critic) => BoardId.parse((await port.post({ from, to, text })).id.toString());
  const setIn = (table, column, value, where) => (database) => database.prepare(`UPDATE ${table} SET ${column} = ${value} WHERE ${where}`).run();
  const unreadableSaid = async () => (await board.forwarderLines()).flatMap(({ unreadable }) => (unreadable === undefined ? [] : [unreadable.record]));

  /** Each place in a message's rows the damage can be, what its forwarder says of it, and what its sender's posts then give for it. */
  const DAMAGED_ROWS = {
    'the sender of a post': { edit: (id) => setIn('posts', 'sender', "'no/../member'", `id = '${id}'`), says: (id) => `the sender of the post ${id}`, inPosts: 'absent' },
    'the recipient of a post': { edit: (id) => setIn('posts', 'recipient', "X'00FF'", `id = '${id}'`), says: (id) => `the recipient of the post ${id}`, inPosts: 'whole' },
    'the id of a post': { edit: (id) => setIn('posts', 'id', "'../../elsewhere'", `id = '${id}'`), says: () => 'a message named in the record', inPosts: 'absent' },
    'the kind of a fact': { edit: (id) => setIn('facts', 'kind', "'../seen'", `about = '${id}'`), says: () => 'a message named in the record', inPosts: 'whole' },
    'the message of a fact': { edit: (id) => setIn('facts', 'about', "X'00'", `about = '${id}'`), says: () => 'a message named in the record', inPosts: 'whole' },
  };
  for (const [what, { edit, says, inPosts }] of Object.entries(DAMAGED_ROWS)) {
    test(`${what}: the messages beside it are given whole, the next post is delivered, and the forwarder says what it cannot read`, async ({ signal }) => {
      const [before, damaged, after] = [await posted('before'), await posted('damaged'), await posted('after')];
      await editedInRecord(board, edit(damaged));
      const [pid] = await board.forwarderPids();
      const next = await settles(signal, posted('next'), 'the next post is delivered');
      const sent = await port.posts(critic, builder);
      const whole = inPosts === 'whole' ? [before, damaged, after, next] : [before, after, next];
      assert.deepEqual([sent.filter(isStandIn), sent.map(({ id }) => id.toString()).sort()], [[], whole.map(String).sort()]);
      assert.deepEqual(await board.forwarderPids(), [pid]);
      assert.ok((await unreadableSaid()).includes(says(damaged)), JSON.stringify(await unreadableSaid()));
    });
  }

  test("a post whose delivered fact the record lost is said in the forwarder's output, and the posts beside it are delivered as ever", async ({ signal }) => {
    const lost = await posted('its delivered fact lost');
    await editedInRecord(board, (database) => database.prepare(`DELETE FROM facts WHERE about = '${lost}' AND kind = 'delivered'`).run());
    await settles(signal, posted('next'), 'the next post is delivered');
    await eventually(signal, unreadableSaid, (said) => said.includes(`the delivered fact of ${lost}`), 'the lost delivered fact is said');
  });

  const listened = async (signal, length) => {
    const handed = [];
    for (let index = 0; index < length; index += 1) {
      const taken = await settles(signal, port.take(critic), 'the next message is handed over');
      handed.push(taken.message);
      await taken.ack();
    }
    return handed;
  };
  const recorded = async () => {
    const items = [];
    for (let after, read; read === undefined || read.records.length > 0; after = read.position) {
      read = await port.records(recorder, { after });
      items.push(...read.records);
    }
    return items;
  };
  const told = (items) => items.map((item) => (isStandIn(item) ? [item.id.toString(), 'cannot be read'] : [item.id.toString(), item.text]));
  const codeOf = (asked) => asked.then(() => 'answered', ({ code }) => code);

  /**
   * A message for each of `values`, posted between two whole ones, the record then holding the value
   * in `column` of the message's row of `table`, and a message posted once the board serves that record.
   */
  const withNumbers = async (signal, { table, column, values = NO_BOARDS_NUMBERS, where }) => {
    const before = await posted('before');
    const damaged = [];
    for (const _ of values) damaged.push(await posted('damaged'));
    const after = await posted('after');
    await editedInRecord(board, (database) => values.forEach((value, index) => setIn(table, column, value, where(damaged[index]))(database)));
    const next = await settles(signal, posted('next'), 'the next post is delivered');
    const withDamagedAs = (text) => [[before, 'before'], ...damaged.map((id) => [id, text]), [after, 'after'], [next, 'next']].map(([id, each]) => [id.toString(), each]);
    return { damaged, next, withDamagedAs };
  };
  const saidOfEach = async (damaged, says) => {
    const said = await unreadableSaid();
    for (const id of damaged) assert.ok(said.includes(says(id)), `${says(id)} in ${JSON.stringify(said)}`);
  };
  const againOf = (signal, id) => settles(signal, codeOf(port.post({ from: builder, to: critic, text: 'damaged', id })), 'the same post again is answered');
  const ofThePost = (id) => `id = '${id}'`;
  const ofTheDelivery = (id) => `about = '${id}' AND kind = 'delivered'`;

  test('a place at the last a board reads leaves no place for a post or a read after it: each is refused board-failed, from any member, and the forwarder says why', async ({ signal }) => {
    await posted('first');
    const last = await posted('at the last place');
    await editedInRecord(board, setIn('posts', 'seq', String(2 ** 52 - 1), ofThePost(last)));
    for (const [from, to] of [[builder, critic], [builder, critic], [orchestrator, builder]]) {
      assert.equal(await settles(signal, codeOf(port.post({ from, to, text: 'after it' })), 'the post is answered'), 'board-failed');
    }
    assert.equal(await settles(signal, codeOf(port.markRead(last, critic)), 'the read is answered'), 'board-failed');
    const said = (await board.forwarderLines()).flatMap(({ failed }) => (failed === undefined ? [] : [failed]));
    assert.ok(said.some(({ why }) => /past every place a board reads/.test(why)), JSON.stringify(said));
  });

  test("a post whose row was removed with its facts left is refused board-failed when posted again under its id, told that a post under another id may be taken, and one under another id is delivered", async ({ signal }) => {
    const removed = await posted('its row removed');
    await editedInRecord(board, (database) => database.prepare(`DELETE FROM posts WHERE id = '${removed}'`).run());
    const again = await settles(signal, port.post({ from: builder, to: critic, text: 'its row removed', id: removed }).then(() => assert.fail('answered'), (error) => error), 'the post again is answered');
    assert.deepEqual([again.code, /may be refused the same way until the record is put right/.test(again.message), /a post under another id/.test(again.message)], ['board-failed', true, true], again.message);
    await settles(signal, posted('under another id'), 'the post under another id is delivered');
  });

  const UNNUMBERED_POSTS = { "a post's commit": { column: 'recorded_in', values: ['0', ...NO_BOARDS_NUMBERS] }, "a post's place in the record": { column: 'seq', values: ['-5', '9223372036854775807'] } };
  for (const [what, numbers] of Object.entries(UNNUMBERED_POSTS)) {
    test(`${what} that no board records is damage to that post: whoever may read it is told so, and every other message is given`, async ({ signal }) => {
      const { damaged, next, withDamagedAs } = await withNumbers(signal, { table: 'posts', where: ofThePost, ...numbers });
      for (const id of damaged) {
        assert.equal(await againOf(signal, id), 'bad-record');
        assert.equal(await codeOf(port.show(critic, id)), 'bad-record');
        assert.equal(await codeOf(port.show(studioCritic, id)), 'unknown-message');
      }
      const all = withDamagedAs('cannot be read');
      const inAnyOrder = (items) => items.map(String).sort();
      assert.deepEqual(inAnyOrder(told(await listened(signal, all.length))), inAnyOrder(all));
      const sent = numbers.column === 'seq' ? all.filter(([id]) => !damaged.map(String).includes(id)) : all;
      assert.deepEqual(told(await port.posts(critic, builder)), sent);
      const given = (await recorded()).filter(({ kind }) => kind !== 'fact');
      assert.ok(given.some(({ id, text }) => id.equals(next) && text === 'next'));
      await saidOfEach(damaged, (id) => `the post ${id}`);
    });
  }

  test("a fact's commit that no board records is damage to that fact alone: its message's facts are refused, and every message is given whole", async ({ signal }) => {
    const { damaged, withDamagedAs } = await withNumbers(signal, { table: 'facts', column: 'recorded_in', values: ['0', ...NO_BOARDS_NUMBERS], where: ofTheDelivery });
    for (const id of damaged) {
      assert.equal(await codeOf(port.facts(critic, id)), 'bad-record');
      assert.equal(await againOf(signal, id), 'answered');
    }
    assert.deepEqual(told(await listened(signal, damaged.length + 3)), withDamagedAs('damaged'));
    assert.deepEqual(told(await port.posts(critic, builder)), withDamagedAs('damaged'));
    const standIns = (await recorded()).filter(isStandIn).map(({ id }) => id.toString());
    assert.deepEqual(standIns, damaged.map(String));
    await saidOfEach(damaged, (id) => `the delivered fact of ${id}`);
  });

  const HISTORIES = {
    "a post's place among its sender's": { table: 'posts', column: 'sent_ordinal', where: ofThePost, of: (id) => `the post ${id} in its sender's`, inPosts: false },
    "a post's place among its recipient's": { table: 'posts', column: 'received_ordinal', where: ofThePost, of: (id) => `the post ${id} in its recipient's`, inPosts: true },
    "a fact's place among its sender's": { table: 'facts', column: 'sender_ordinal', where: ofTheDelivery, of: (id) => `the delivered fact of ${id} in its sender's`, inPosts: true },
    "a fact's place among its recipient's": { table: 'facts', column: 'recipient_ordinal', where: ofTheDelivery, of: (id) => `the delivered fact of ${id} in its recipient's`, inPosts: true },
  };
  for (const [what, { of, inPosts, ...numbers }] of Object.entries(HISTORIES)) {
    test(`${what} history that no board records takes it out of that history alone: the message and every other is given whole, and the forwarder says which`, async ({ signal }) => {
      const { damaged, withDamagedAs } = await withNumbers(signal, numbers);
      for (const id of damaged) {
        assert.equal((await port.show(critic, id)).text, 'damaged');
        assert.equal(await againOf(signal, id), 'answered');
      }
      const all = withDamagedAs('damaged');
      assert.deepEqual(told(await listened(signal, all.length)), all);
      assert.deepEqual(told(await port.posts(critic, builder)), inPosts ? all : all.filter(([id]) => !damaged.map(String).includes(id)));
      assert.deepEqual((await recorded()).filter(isStandIn), []);
      await saidOfEach(damaged, (id) => `the place of ${of(id)} history`);
    });
  }

  for (const [mark, { column, done }] of Object.entries({ read: { column: 'left_unread_in', done: "left its recipient's unread messages" }, acknowledged: { column: 'acknowledged_in', done: 'was acknowledged' } })) {
    test(`the commit a post was ${mark} in that no board records leaves it ${mark}, and the forwarder says which`, async ({ signal }) => {
      const { damaged, withDamagedAs } = await withNumbers(signal, { table: 'posts', column, where: ofThePost });
      const ids = damaged.map(String);
      const others = withDamagedAs('damaged').filter(([id]) => !ids.includes(id));
      const whole = withDamagedAs('damaged');
      const listens = mark === 'acknowledged' ? others : whole;
      assert.equal(await port.unreadCount(critic, SessionId.parse('session-one')), (mark === 'read' ? others : whole).length);
      assert.deepEqual(told(await listened(signal, listens.length)), listens);
      assert.deepEqual(told(await port.posts(critic, builder)), whole);
      await saidOfEach(damaged, (id) => `the commit the post ${id} ${done} in`);
    });
  }

  test("a refusal's commit that no board records answers the same post again bad-record", async ({ signal }) => {
    const refusedPosts = NO_BOARDS_NUMBERS.map(() => BoardId.fresh(systemClock));
    const again = (id) => settles(signal, codeOf(port.post({ from: studioCritic, to: critic, text: 'not granted', id })), 'the post is answered');
    for (const id of refusedPosts) assert.equal(await again(id), 'not-granted');
    await editedInRecord(board, (database) => refusedPosts.forEach((id, index) => setIn('refusals', 'recorded_in', NO_BOARDS_NUMBERS[index], `request = '${id}.json'`)(database)));
    for (const id of refusedPosts) assert.equal(await again(id), 'bad-record');
    await saidOfEach(refusedPosts, (id) => `the refusal of ${studioCritic}'s request ${id}.json`);
  });

  test("a post's commit damaged while the forwarder serves leaves the same post again answered, and its recipient and its sender's posts given what comes after it", async ({ signal }) => {
    const [pid] = await board.forwarderPids();
    for (const value of NO_BOARDS_NUMBERS) {
      const damaged = await posted('damaged');
      await editedAsItIs(board, setIn('posts', 'recorded_in', value, ofThePost(damaged)), signal);
      assert.ok(['answered', 'bad-record'].includes(await againOf(signal, damaged)), value);
      const after = await settles(signal, posted('after'), 'the next post is delivered');
      const [, second] = await listened(signal, 2);
      assert.equal(second.id.toString(), after.toString());
      await eventually(signal, () => port.posts(critic, builder).catch(() => []), (sent) => sent.some(({ id }) => id.equals(after)), "the sender's posts go on");
    }
    assert.deepEqual(await board.forwarderPids(), [pid]);
  });

  /**
   * Has a command start the board's forwarder, and waits until the lease says it failed. A post that
   * starts one itself can see it live for the moment before it fails, and asks again only a part of
   * a lease later.
   */
  const forwarderStartedAndFailed = async (signal) => {
    await settles(signal, newPort().take(critic, { timeout: 0 }), 'a command that starts a forwarder is answered');
    await eventually(signal, () => readForwarderLease(boardFolder(board.folder)), (lease) => lease?.failed !== undefined, 'the lease says why the forwarder failed');
  };

  /** Each way the record can be such that no forwarder can serve it, and words its forwarder's reason gives. */
  const UNSERVABLE_RECORDS = {
    'whose count of its commits is not its own': { edit: (file) => editedSql(file, 'UPDATE commits SET number = number + 5'), says: /refused bad-record/ },
    'whose header is overwritten': { edit: (file) => overwritten(file, 0, 512), says: /answered "file is not a database"/ },
    "whose posts table's first page is overwritten": { edit: async (file) => overwritten(file, ...(await rootPageOf(file, 'posts'))), says: /answered "database disk image is malformed"/ },
    'that its forwarder may not open': { edit: (file) => chmod(file, 0o000), says: /answered "unable to open database file"/ },
  };
  for (const [what, { edit, says }] of Object.entries(UNSERVABLE_RECORDS)) {
    test(`a record ${what}: a post and a read are answered with the forwarder's reason, through a board opened before or after, which still shows from the views, and a listen waits through it`, async ({ signal }) => {
      const first = await posted('before the damage');
      await board.stop();
      await edit(boardFolder(board.folder).record);
      await board.allowForwarders();
      await forwarderStartedAndFailed(signal);
      const answered = await settles(signal, port.post({ from: builder, to: critic, text: 'after the damage' }), 'the post is answered');
      assert.deepEqual([answered.queued, says.test(answered.why), /tell whoever runs the board/i.test(answered.why)], ['unreachable', true, true], JSON.stringify(answered));
      const read = await settles(signal, port.markRead(first, critic), 'the read is answered');
      assert.deepEqual([read.recorded, read.queued, says.test(read.why)], [false, 'unreachable', true], JSON.stringify(read));
      assert.equal(await settles(signal, port.take(builder, { timeout: 300 }), 'the listen ends at its timeout'), undefined);
      const openedAfter = newPort();
      assert.equal((await settles(signal, openedAfter.show(critic, first), 'a board opened after shows')).text, 'before the damage');
      const answeredAfter = await settles(signal, newPort().post({ from: builder, to: critic, text: 'through a board opened after' }), 'the post through a board opened after is answered');
      assert.deepEqual([answeredAfter.queued, says.test(answeredAfter.why)], ['unreachable', true], JSON.stringify(answeredAfter));
      assert.equal((await port.show(critic, first)).text, 'before the damage');
    });
  }

  test("a member's recorded refusal whose reason cannot be read answers the same post again bad-record, saying the request was refused, and a refusal under no request's name is passed over", async ({ signal }) => {
    const id = BoardId.fresh(systemClock);
    const again = () => port.post({ from: studioCritic, to: critic, text: 'not granted', id }).then(() => assert.fail('taken'), ({ code, message }) => ({ code, message }));
    await posted('a first commit');
    await editedInRecord(board, (database) => {
      const { number: commit } = database.prepare('SELECT number FROM commits').get();
      const refuse = database.prepare('INSERT INTO refusals (owner, request, code, why, of_one_message, recorded_in) VALUES (?, ?, ?, ?, 0, ?)');
      refuse.run(studioCritic.toString(), `${id}.json`, 'not-granted', new Uint8Array([0, 255]), commit);
      for (const noFile of ['../../elsewhere', 'in/a/folder', 'x'.repeat(300)]) refuse.run(studioCritic.toString(), noFile, 'not-granted', 'no', commit);
      refuse.run('no/../member', `${id}.json`, 'not-granted', 'no', commit);
    });
    const refused = await settles(signal, again(), 'the post is answered');
    assert.deepEqual([refused.code, /cannot read the reason/.test(refused.message)], ['bad-record', true], refused.message);
    await settles(signal, posted('still delivered'), 'the next post is delivered');
  });

  /** A board whose forwarder has ended, whose message `id` is damaged in its published view, as `damage` does it to the commit's file. */
  const withViewDamaged = async (damage) => {
    const id = await posted('first');
    await board.stop();
    const commits = boardFolder(board.folder).views.commit(1);
    await damage(commits);
    return id;
  };

  test("what a member is told of a message it may not read whose view is damaged is what it is told of one the board does not hold, and one that may read it is told to ask again", async () => {
    const id = await withViewDamaged((file) => writeFile(file, `SECRET${' '.repeat(2000)}`));
    for (const ask of ['show', 'facts']) {
      const answerTo = (of) => port[ask](studioCritic, of).then((answer) => ({ answer }), ({ code, message }) => ({ code, message: message.replaceAll(of.toString(), '<id>') }));
      assert.deepEqual(await answerTo(id), await answerTo(BoardId.parse('01KCB6Y0P0000000000000000Z')), ask);
    }
    await assert.rejects(port.show(critic, id), ({ code, message }) => code === 'bad-record' && /ask again once it has/.test(message) && !message.includes('SECRET'));
  });

  test("a damaged link of a post says to nobody but its recipient that the board holds the message, and a damaged link of a fact refuses only the message's facts", async () => {
    const [post, fact] = [await posted('its post link'), await posted('its fact link')];
    await board.stop();
    const { links } = boardFolder(board.folder).views;
    for (const link of [`${post}.post`, `${fact}.delivered`]) {
      await rm(path.join(links, link));
      await symlink('SECRET', path.join(links, link));
    }
    const refusal = (asked) => asked.then((answer) => assert.fail(JSON.stringify(answer)), ({ code, message }) => [code, message.includes('SECRET')]);
    assert.deepEqual(await refusal(port.show(studioCritic, post)), ['unknown-message', false]);
    assert.deepEqual(await refusal(port.show(critic, post)), ['bad-record', false]);
    assert.deepEqual(await refusal(port.facts(critic, fact)), ['bad-record', false]);
    assert.equal((await port.show(critic, fact)).text, 'its fact link');
    assert.deepEqual(await port.facts(studioCritic, fact), {});
  });

  test("a post's link that names more bytes than its commit's file holds, however many, is refused as a damaged view, and nothing of that size is read", async () => {
    const id = await posted('its link says too much');
    await board.stop();
    const link = path.join(boardFolder(board.folder).views.links, `${id}.post`);
    await rm(link);
    await symlink(`1.0.${Number.MAX_SAFE_INTEGER - 1}:${builder}:${critic}`, link);
    await assert.rejects(port.show(critic, id), ({ code, message }) => code === 'bad-record' && /past the end of its file/.test(message));
  });

  test("a session goes on being handed and committed messages where the read of one it was handed cannot be read", async ({ signal }) => {
    const session = SessionId.parse('session-one');
    const [first, second] = [await posted('first'), await posted('second')];
    await port.commitWake(critic, { session, ids: [first.toString()], at: 1000 });
    await port.markRead(first, critic);
    await editedInRecord(board, setIn('facts', 'record', "'{}'", `about = '${first}' AND kind = 'read'`));
    assert.equal((await settles(signal, port.nextUnread(critic, { session }), 'the next unread message is given')).id.toString(), second.toString());
    assert.equal(await settles(signal, port.commitWake(critic, { session, ids: [second.toString()], at: 2000, follows: 1000 }), 'the wake is committed'), true);
  });

  test('a view with a named pipe in its place is answered at once as one the forwarder did not publish, never waited on', async ({ signal }) => {
    const id = await withViewDamaged(async (file) => {
      await rm(file);
      execFileSync('mkfifo', [file]);
    });
    await assert.rejects(settles(signal, port.show(critic, id), 'the show is answered'), ({ code, message }) => code === 'bad-record' && /no regular file/.test(message));
  });

  test('a wait for a message whose view is damaged is given the message whole once the forwarder it asks for has published the view again', async ({ signal }) => {
    const id = await withViewDamaged((file) => writeFile(file, 'SECRET'));
    await board.allowForwarders();
    const taken = await settles(signal, port.take(critic), 'the message is handed over');
    assert.deepEqual([taken.message.id.toString(), taken.message.text], [id.toString(), 'first']);
  });

  test("a recorder is given the record beside a damaged one, and the orchestrator's posts are as they were", async ({ signal }) => {
    const [damaged, whole] = [await posted('damaged'), await posted('whole', orchestrator, builder)];
    await editedInRecord(board, setIn('facts', 'record', "'{}'", `about = '${damaged}'`));
    const read = await eventually(signal, () => port.records(recorder, {}), ({ records }) => records.length === 4, 'each record is given');
    assert.deepEqual(read.records.filter(isStandIn).map(({ id }) => id.toString()), [damaged.toString()]);
    assert.deepEqual((await port.posts(recorder, orchestrator)).map(({ id }) => id.toString()), [whole.toString()]);
  });
});
