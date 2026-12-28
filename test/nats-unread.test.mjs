import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { clientOver } from '../src/nats/board-client.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { unreadOf } from '../src/nats/unread.mjs';
import { ASKS, LOOK_WALK, lookWalk } from '../src/nats/unread-walk.mjs';
import { answeredWalk } from '../src/walk.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { EMPTY_WAKE_RECORD, withWake } from '../src/wake-record.mjs';
import { otherWorkFirst, steppedClock, virtualClock } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { MEMBERS } from './support/values/members.mjs';
import { apiReply, connectionToUnreadBucket } from './support/values/nats/stub-connection.mjs';

const [critic, builder] = [MemberId.parse(MEMBERS.critic), MemberId.parse(MEMBERS.builder)];
const session = SessionId.parse('s');
const at = '2026-12-08T10:00:00.000Z';
/** `count` message ids, oldest first. */
const idsOf = (count) => Array.from({ length: count }, (_, index) => BoardId.parse(`01JDQ000000000000000${String(index).padStart(6, '0')}`));
const addressOf = (id) => ({ to: critic, id, from: builder });
/** A message's key in the critic's entries of the `unread` bucket. */
const keyOf = (id) => SUBJECTS.address(addressOf(id));

/**
 * The board a walk is answered from: the critic's entries, each key with its sequence in the bucket,
 * by default the order `keys` gives; the ids it holds no longer unread; and the ids whose post it holds.
 * A settled entry leaves the entries.
 */
const boardHolding = ({ keys, seqs = keys.map((_, index) => index + 1), noLongerUnread = [], posts = [] }) => ({ entries: new Map(keys.map((key, index) => [key, seqs[index]])), noLongerUnread: new Set(noLongerUnread.map(String)), posts: new Set(posts.map(String)) });

/**
 * One look's walk over `board`, its asks answered from it: time is left for the walk's first
 * `timeLeft` asks of it. The requests are the walk's asks of the board, each as `<ask> <id or key>`.
 */
async function look(board, { passing = [], timeLeft = Infinity } = {}) {
  const requests = [];
  let left = timeLeft;
  const asked = (answer) => (ask) => {
    requests.push(`${ask.ask} ${ask.address?.id ?? ask.key}`);
    return answer(ask);
  };
  const found = await answeredWalk(lookWalk(board.entries, new Set(passing.map(String))), {
    [ASKS.timeLeft]: () => (left -= 1) >= 0,
    [ASKS.noLongerUnread]: asked(({ address }) => board.noLongerUnread.has(address.id.toString())),
    [ASKS.settle]: asked(({ key }) => void board.entries.delete(key)),
    [ASKS.post]: asked(({ address }) => (board.posts.has(address.id.toString()) ? { id: address.id.toString() } : undefined)),
  }, LOOK_WALK);
  return { found: found?.id, requests };
}

test("a look hands over the oldest entry's message still unread, passing over the messages it is told to pass without a request", async () => {
  const [first, second, third] = idsOf(3);
  const board = boardHolding({ keys: [first, second, third].map(keyOf), posts: [first, second, third] });
  assert.deepEqual(await look(board, { passing: [first] }), { found: second.toString(), requests: [`no-longer-unread ${second}`, `post ${second}`] });
});

test('a look walks the entries in the order of their sequence in the bucket, not the order they are held in, as for an entry written again with a newer sequence', async () => {
  const [rewritten, older] = idsOf(2);
  const board = boardHolding({ keys: [keyOf(rewritten), keyOf(older)], seqs: [7, 3], posts: [rewritten, older] });
  assert.deepEqual(await look(board), { found: older.toString(), requests: [`no-longer-unread ${older}`, `post ${older}`] });
});

test('a look that finds a message to hand over has removed every message no longer unread it passed over', async () => {
  const ids = idsOf(5);
  const ready = ids.at(-1);
  const board = boardHolding({ keys: ids.map(keyOf), noLongerUnread: ids.slice(0, -1), posts: ids });
  const { found, requests } = await look(board);
  assert.equal(found, ready.toString());
  assert.deepEqual(requests, [...ids.slice(0, -1).flatMap((id) => [`no-longer-unread ${id}`, `settle ${keyOf(id)}`]), `no-longer-unread ${ready}`, `post ${ready}`]);
  assert.deepEqual([...board.entries.keys()], [keyOf(ready)]);
});

test('a look removes an entry whose key names no message, and leaves one whose post the board does not hold', async () => {
  const [missing, held] = idsOf(2);
  const board = boardHolding({ keys: ['not.a.message', keyOf(missing), keyOf(held)], posts: [held] });
  assert.deepEqual(await look(board), { found: held.toString(), requests: ['settle not.a.message', `no-longer-unread ${missing}`, `post ${missing}`, `no-longer-unread ${held}`, `post ${held}`] });
  assert.deepEqual([...board.entries.keys()], [keyOf(missing), keyOf(held)]);
});

test("a look leaves the newest entry though its message is no longer unread, as that entry says how far the server has copied the member's posts, and removes it once a newer one is there", async () => {
  const [older, newest, later] = idsOf(3);
  const board = boardHolding({ keys: [older, newest].map(keyOf), noLongerUnread: [older, newest, later], posts: [older, newest, later] });
  assert.equal((await look(board)).found, undefined);
  assert.deepEqual([...board.entries.keys()], [keyOf(newest)]);
  board.entries.set(keyOf(later), 9);
  await look(board);
  assert.deepEqual([...board.entries.keys()], [keyOf(later)]);
});

test('a look with no time left hands over the message behind the entry left of a member that has read everything, however new the connection that looks', async () => {
  const [read, ready] = idsOf(2);
  const board = boardHolding({ keys: [read, ready].map(keyOf), noLongerUnread: [read], posts: [read, ready] });
  assert.equal((await look(board, { timeLeft: 0 })).found, ready.toString());
  assert.deepEqual([...board.entries.keys()], [keyOf(ready)]);
});

test("a look past a backlog of messages no longer unread and not yet settled overruns its timeout by two entries' work, not by the backlog's", async () => {
  const ids = idsOf(200);
  const outOfTime = await look(boardHolding({ keys: ids.map(keyOf), noLongerUnread: ids }), { timeLeft: 0 });
  assert.deepEqual(outOfTime, { found: undefined, requests: ids.slice(0, 2).flatMap((id) => [`no-longer-unread ${id}`, `settle ${keyOf(id)}`]) });
  const timeForTwoMore = await look(boardHolding({ keys: ids.map(keyOf), noLongerUnread: ids }), { timeLeft: 2 });
  assert.equal(timeForTwoMore.requests.length, 8);
});

test('looks with no time to wait each remove what they pass of a backlog of messages no longer unread and not yet settled, so one reaches the message behind it', async () => {
  const ids = idsOf(41);
  const ready = ids.at(-1);
  const board = boardHolding({ keys: ids.map(keyOf), noLongerUnread: ids.slice(0, -1), posts: [ready] });
  const found = [];
  for (let looks = 0; looks <= (ids.length - 1) / 2; looks += 1) found.push((await look(board, { timeLeft: 0 })).found);
  assert.deepEqual(found, [...Array.from({ length: (ids.length - 1) / 2 }, () => undefined), ready.toString()]);
});

/** The critic's unread entries for `ids`, as the server holds them in the `unread` bucket. */
const entriesOf = (ids) => ids.map((id, index) => ({ subject: `$KV.unread.${keyOf(id)}`, seq: index + 1 }));
/** The critic's unread messages, looked for over `connection`, with `handed` the run's hand-over. */
const unreadOver = async (connection, handed, clock) => {
  const client = await clientOver(connection, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock));
  const record = withWake(EMPTY_WAKE_RECORD, { session, ids: handed.map(String), at: 0 }, new Set());
  return unreadOf(client, critic, { read: async () => ({ record }) });
};

const viewHeld = () => apiReply({ type: 'io.nats.jetstream.api.v1.consumer_create_response', error: { code: 400, err_code: 10148, description: 'consumer already exists' } });
/** The three waits of a look, each with the connection whose server keeps the look in it. */
const WAITS = {
  'for a new message': connectionToUnreadBucket({ entries: [] }),
  'for a view name that is free': { ...connectionToUnreadBucket({ entries: [] }), request: async () => viewHeld() },
  'for its view to catch up': connectionToUnreadBucket({ entries: entriesOf(idsOf(1)), handedAtOnce: 0 }),
};
for (const [what, connection] of Object.entries(WAITS)) {
  test(`a look waiting ${what} settles once its connection closes, and leaves nothing sleeping on its clock`, async (t) => {
    const clock = steppedClock();
    let close;
    const closed = new Promise((resolve) => { close = resolve; });
    const client = await clientOver({ ...connection, closed: () => closed }, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock));
    const unread = unreadOf(client, critic, { read: async () => ({ record: EMPTY_WAKE_RECORD }) });
    const looking = client.whileOpen(unread.next({ session }, clock.now() + 25_000, []));
    looking.catch(() => {});
    await eventually(t.signal, clock.sleeping, (sleeping) => sleeping > 0, `the look waits ${what}`);
    close();
    await assert.rejects(settles(t.signal, looking, 'the look ends with its connection'), (error) => error instanceof BoardRefusal && error.code === 'no-board');
    await otherWorkFirst();
    assert.equal(clock.sleeping(), 0);
  });
}

test('a look that hears a message while it waits leaves nothing sleeping on its clock', async (t) => {
  const clock = steppedClock();
  const [id] = idsOf(1);
  const post = newPost({ id, from: builder, to: critic, text: 'during the look', verifiedBy: 'credential', at, threadOf: () => undefined });
  const connection = connectionToUnreadBucket({ entries: [], stored: new Map([[SUBJECTS.post(addressOf(id)), serialiseRecord(post)]]) });
  let hear;
  const listening = { ...connection, subscribe: (inbox, options) => {
    hear = ({ subject, seq }) => options.callback(null, { subject, reply: `$JS.ACK.KV_unread.v.1.${seq}.1.1765188000000000000.0`, headers: undefined, data: new Uint8Array(), string: () => '' });
    return connection.subscribe(inbox, options);
  } };
  const looking = (await unreadOver(listening, [], clock)).next({ session }, clock.now() + 25_000, []);
  await eventually(t.signal, clock.sleeping, (sleeping) => sleeping > 0, 'the look waits for a new message');
  hear(entriesOf([id])[0]);
  assert.equal((await settles(t.signal, looking, 'the look hears the message')).text, 'during the look');
  assert.equal(clock.sleeping(), 0);
});

test('each look past a backlog already handed to the run asks the server only to make its view, ask about it and remove it, never a request per message', async () => {
  const ids = idsOf(1000);
  const connection = connectionToUnreadBucket({ entries: entriesOf(ids) });
  const clock = virtualClock();
  const unread = await unreadOver(connection, ids, clock);
  for (let looks = 0; looks < 4; looks += 1) {
    connection.asked.length = 0;
    assert.equal(await unread.next({ session }, clock.now(), new Set()), undefined);
    assert.deepEqual(connection.asked.map((subject) => subject.split('.').slice(2, 4).join(' ')), ['CONSUMER CREATE', 'CONSUMER INFO', 'CONSUMER DELETE']);
  }
});

test("a connection's first look, with no time to wait, finds the newest of a backlog of unread messages when the run was handed the rest", async () => {
  const ids = idsOf(500);
  const newest = ids.at(-1);
  const post = newPost({ id: newest, from: builder, to: critic, text: 'backlog', verifiedBy: 'credential', at, threadOf: () => undefined });
  const connection = connectionToUnreadBucket({ entries: entriesOf(ids), stored: new Map([[SUBJECTS.post(addressOf(newest)), serialiseRecord(post)]]), handedAtOnce: 100 });
  const clock = virtualClock();
  const unread = await unreadOver(connection, ids.slice(0, -1), clock);
  const found = await unread.next({ session }, clock.now(), new Set());
  assert.equal(found?.id.toString(), newest.toString());
});

test('a walk whose ask has no answer is refused, naming the ask', async () => {
  const asking = (function* walk() { yield { ask: 'unheard' }; }());
  await assert.rejects(answeredWalk(asking, { [ASKS.post]: () => undefined }, LOOK_WALK), /a look's walk asked for unheard, which nothing answers/);
});

/** A post from the builder to the critic, and its read, as the board records them. */
const postOf = (id) => serialiseRecord(newPost({ id, from: builder, to: critic, text: 'backlog', verifiedBy: 'credential', at, threadOf: () => undefined }));
const readOf = (id) => serialiseRecord(newFact({ fact: 'read', about: id, by: critic, at }));
const returnedOf = (id) => serialiseRecord(newFact({ fact: 'returned', about: id, by: critic, at, successor: builder }));
/**
 * The board's records: the posts of `posted`, the reads of `read` and the returns of `returned`, each under
 * its subject.
 */
const recordsOf = ({ posted = [], read = [], returned = [] }) => new Map([...returned.map((id) => [SUBJECTS.fact('returned', addressOf(id)), returnedOf(id)]), ...posted.map((id) => [SUBJECTS.post(addressOf(id)), postOf(id)]), ...read.map((id) => [SUBJECTS.fact('read', addressOf(id)), readOf(id)])]);

test('a look given no time past a backlog of read messages works two entries, removing them, and asks the server nothing more of the backlog', async () => {
  const ids = idsOf(20);
  const connection = connectionToUnreadBucket({ entries: entriesOf(ids), stored: recordsOf({ read: ids }) });
  const clock = virtualClock();
  const unread = await unreadOver(connection, [], clock);
  assert.equal(await unread.next({ session }, clock.now(), new Set()), undefined);
  const worked = ids.slice(0, 2);
  assert.deepEqual(connection.removed, worked.map(keyOf));
  assert.deepEqual(connection.asked.filter((subject) => !subject.startsWith('$JS.API.CONSUMER.')), worked.flatMap((id) => [...['read', 'returned'].map((kind) => `$JS.API.DIRECT.GET.BOARD.${SUBJECTS.fact(kind, addressOf(id))}`), `$KV.unread.${keyOf(id)}`]));
});

test('a look that finds a message removes from the bucket each read message it passed over', async () => {
  const ids = idsOf(4);
  const ready = ids.at(-1);
  const connection = connectionToUnreadBucket({ entries: entriesOf(ids), stored: recordsOf({ posted: ids, read: ids.slice(0, -1) }) });
  const clock = virtualClock();
  const unread = await unreadOver(connection, [], clock);
  const found = await unread.next({ session }, clock.now() + 60_000, new Set());
  assert.equal(found?.id.toString(), ready.toString());
  assert.deepEqual(connection.removed, ids.slice(0, -1).map(keyOf));
});

test("A54 a returned message's entry is settled by the walk, and handed to nobody", async () => {
  const [returned, waiting] = idsOf(2);
  const connection = connectionToUnreadBucket({ entries: entriesOf([returned, waiting]), stored: recordsOf({ posted: [returned, waiting], returned: [returned] }) });
  const clock = virtualClock();
  const unread = await unreadOver(connection, [], clock);
  const found = await unread.next({ session }, clock.now() + 60_000, new Set());
  assert.deepEqual([found?.id.toString(), connection.removed], [waiting.toString(), [keyOf(returned)]]);
});

test('A54 a message read or returned whose entry is left is not counted as waiting, and a wake record holds it no longer', async () => {
  const [read, returned, waiting] = idsOf(3);
  const connection = connectionToUnreadBucket({ entries: entriesOf([read, returned, waiting]), stored: recordsOf({ read: [read], returned: [returned] }) });
  const unread = await unreadOver(connection, [], virtualClock());
  assert.equal(await unread.count({ session }), 1);
  assert.deepEqual(await unread.noLongerUnreadAmong([read, returned, waiting].map(String)), new Set([read, returned].map(String)));
});

test('a look asks the server once whether the newest entry it leaves is of a message no longer unread, however many looks follow', async () => {
  const [newest] = idsOf(1);
  const connection = connectionToUnreadBucket({ entries: entriesOf([newest]), stored: recordsOf({ posted: [newest], read: [newest] }) });
  const clock = virtualClock();
  const unread = await unreadOver(connection, [], clock);
  for (let looks = 0; looks < 3; looks += 1) assert.equal(await unread.next({ session }, clock.now(), new Set()), undefined);
  assert.deepEqual(connection.asked.filter((subject) => subject.startsWith('$JS.API.DIRECT.GET.')), ['read', 'returned'].map((kind) => `$JS.API.DIRECT.GET.BOARD.${SUBJECTS.fact(kind, addressOf(newest))}`));
  assert.deepEqual(connection.removed, []);
});

test('a delivered message the server has not copied among the unread entries yet is counted as waiting', async () => {
  const [copied, notYet] = idsOf(2);
  const connection = connectionToUnreadBucket({ entries: entriesOf([copied]), posted: [{ subject: SUBJECTS.post(addressOf(notYet)), seq: 12 }] });
  assert.equal(await (await unreadOver(connection, [], virtualClock())).count({ session }), 2);
});

test("A67 a look, a count and a wake record's check each ask for the member's unread entries without their messages' text", async () => {
  const ids = idsOf(1);
  const connection = connectionToUnreadBucket({ entries: entriesOf(ids) });
  const clock = virtualClock();
  const unread = await unreadOver(connection, ids, clock);
  await unread.next({ session }, clock.now(), new Set());
  await unread.count({ session });
  await unread.noLongerUnreadAmong(ids.map(String));
  assert.deepEqual(connection.made.map(({ headers_only: withoutText }) => withoutText), [true, true, true, true]);
});
