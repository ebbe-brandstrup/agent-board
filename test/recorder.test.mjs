import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { ASKS, recorderWalk, SPANS_PER_SEND } from '../src/recorder/recorder-walk.mjs';
import { rowsOf } from '../src/recorder/rows.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { standInFor, unreadableMessage } from '../src/unreadable.mjs';
import { answeredWalk } from '../src/walk.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';

const [builder, critic, recorder] = ['run/builder', 'run/critic', 'run/recorder'].map((id) => MemberId.parse(id));
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const at = (second) => timeText(msOfTime('2026-11-27T10:00:00.000Z') + second * 1000);
const idOf = (second) => BoardId.parse(`01JDQ00000000000000000${String(second).padStart(4, '0')}`);
/** A post as the board's records give it, stored at its second, and placed by it in the board's order. */
const postAt = (second, from = builder, to = critic) => Object.freeze({ ...newPost({ id: idOf(second), from, to, text: `at ${second}`, verifiedBy: 'grants-alone', at: at(second), threadOf: () => undefined }), place: second + 1 });
const FILE = '/views/board.sqlite';
/**
 * More asks than any case's walk needs. The walk is answered without a timer, so a walk that asked
 * on for ever would hold the process past the watchdog; past this it fails instead.
 */
const MOST_ASKS = 1000;
const WHERE = '/the/board';

/**
 * A recorder's walk, its asks answered from values: the board gives `records` two at a time from a
 * position that counts them, and shows the recorder only the messages `shows` lets through; the view
 * holds `position`, which each apply moves on unless it `keepsPosition`, the ids of each sender's
 * newest message (`newest`) and the message rows queued for their spans (`queued`), from which each
 * `sent` drops its spans unless it `keepsQueued`. `fail` gives the error an ask of a kind fails with, by its count of
 * that kind, where it fails. Every ask is logged in `asks` as its kind, with the position a read is
 * made after and the number of spans a send carries; every line said in `lines`. A board that
 * `ignoresAfter` reads from its start every time. A walk that asks more than `MOST_ASKS` times fails.
 */
async function walkOf({ records = [], position, keepsPosition = false, keepsQueued = false, ignoresAfter = false, newest = [], queued = [], mayPost = false, shows = () => true, fail = {}, watching = false, sending = false, passes = 1 }, { asks = [], lines = [] } = {}) {
  const view = { position, queued: [...queued], applied: [] };
  const counts = {};
  const failing = (kind) => {
    counts[kind] = (counts[kind] ?? 0) + 1;
    const error = fail[kind]?.(counts[kind]);
    if (error !== undefined) throw error;
  };
  let sleeps = passes;
  let asked = 0;
  const bounded = (answers) => Object.fromEntries(Object.entries(answers).map(([kind, answer]) => [kind, (ask) => {
    asked += 1;
    if (asked > MOST_ASKS) throw new Error(`the walk asked more than ${MOST_ASKS} times`);
    return answer(ask);
  }]));
  const result = await answeredWalk(recorderWalk({ member: recorder, where: WHERE, file: FILE, watching, sending }), bounded({
    [ASKS.mayPost]: () => (asks.push('mayPost'), mayPost),
    [ASKS.open]: () => void asks.push('open'),
    [ASKS.newest]: () => (asks.push('newest'), newest),
    [ASKS.show]: ({ id }) => {
      asks.push(`show ${id}`);
      if (!shows(id)) throw new BoardRefusal('unknown-message', 'no such message');
      failing('show');
    },
    [ASKS.say]: ({ line }) => void lines.push(line),
    [ASKS.position]: () => (asks.push('position'), view.position),
    [ASKS.records]: ({ after }) => {
      asks.push(`records ${after}`);
      failing('records');
      const from = after === undefined || ignoresAfter ? 0 : Number(after);
      return { records: records.slice(from, from + 2), position: String(Math.min(from + 2, records.length)) };
    },
    [ASKS.apply]: ({ rows, position: given }) => {
      view.applied.push(rows);
      if (!keepsPosition) view.position = given;
      view.queued.push(...rows.messages);
      return rows.messages.length + rows.facts.length;
    },
    [ASKS.unsent]: ({ most }) => (asks.push('unsent'), view.queued.slice(0, most)),
    [ASKS.send]: ({ body }) => {
      asks.push(`send ${body.resourceSpans[0].scopeSpans[0].spans.length}`);
      failing('send');
    },
    [ASKS.sent]: ({ ids }) => {
      asks.push(`sent ${ids.length}`);
      if (!keepsQueued) view.queued = view.queued.filter(({ id }) => !ids.includes(id));
    },
    [ASKS.sleep]: () => (asks.push('sleep'), (sleeps -= 1) > 0),
  }), 'a recorder');
  return { result, asks, lines, view };
}

const reads = (asks) => asks.filter((ask) => ask.startsWith('records '));

test('a recorder whose member may post is refused as may-post, and reads nothing', async () => {
  const asks = [];
  const walk = recorderWalk({ member: recorder, where: WHERE, file: FILE, watching: false, sending: false });
  await assert.rejects(answeredWalk(walk, { [ASKS.mayPost]: () => (asks.push('mayPost'), true) }, 'a recorder'), refusedAs('may-post'));
  assert.deepEqual(asks, ['mayPost']);
});

test('one pass reads the board until it gives nothing more, says where it records first, and counts the new rows', async () => {
  const first = postAt(1);
  const records = [first, newFact({ fact: 'delivered', about: first.id, by: builder, at: at(1) }), postAt(2), postAt(3), postAt(4)];
  const { result, asks, lines, view } = await walkOf({ records });
  assert.deepEqual(lines, [{ recording: WHERE, view: FILE }]);
  assert.deepEqual(result, { pass: { recorded: 5, sent: 0 } });
  assert.deepEqual(reads(asks), ['records undefined', 'records 2', 'records 4', 'records 5']);
  assert.deepEqual(view.applied, [rowsOf(records.slice(0, 2)), rowsOf(records.slice(2, 4)), rowsOf(records.slice(4))]);
});

test('a message the board cannot read makes no row, is said once a run by its id, and holds back no record after it', async () => {
  const damaged = standInFor(idOf(2));
  const { result, lines, view } = await walkOf({ records: [postAt(1), damaged, damaged, postAt(3)], ignoresAfter: false });
  assert.deepEqual([result, view.applied], [{ pass: { recorded: 2, sent: 0 } }, [rowsOf([postAt(1)]), rowsOf([postAt(3)])]]);
  assert.deepEqual(lines.slice(1), [{ unreadable: { message: idOf(2).toString(), why: damaged.unreadable } }]);
});

test("a view whose newest message the board holds and cannot read is the board's view", async () => {
  const { result } = await walkOf({ newest: [idOf(1)], fail: { show: () => unreadableMessage(idOf(1)) } });
  assert.deepEqual(result, { pass: { recorded: 0, sent: 0 } });
});

test('a pass asks the view for its position once, and reads on from the position each read gave, so it ends with the board\'s records whatever the view answers', async () => {
  const records = [postAt(1), postAt(2), postAt(3), postAt(4), postAt(5)];
  const { result, asks } = await walkOf({ records, keepsPosition: true });
  assert.deepEqual(result, { pass: { recorded: 5, sent: 0 } });
  assert.deepEqual(asks.filter((ask) => ask === 'position' || ask.startsWith('records ')), ['position', 'records undefined', 'records 2', 'records 4', 'records 5']);
});

test('a pass ends its reading when the board gives a position the pass already had, so it ends whatever the board reads from', async () => {
  const records = [postAt(1), postAt(2), postAt(3)];
  const { result, asks } = await walkOf({ records, ignoresAfter: true });
  assert.deepEqual(result, { pass: { recorded: 2, sent: 0 } });
  assert.deepEqual(reads(asks), ['records undefined', 'records 2']);
});

test("a recorder started again goes on from where its view got to, and reads nothing again", async () => {
  const records = [postAt(1), postAt(2), postAt(3)];
  const { result, asks } = await walkOf({ records, position: '3', newest: [idOf(3).toString()] });
  assert.deepEqual(result, { pass: { recorded: 0, sent: 0 } });
  assert.deepEqual(reads(asks), ['records 3']);
});

test("a view whose newest message is from a sender the board no longer shows the recorder is kept, where it shows another sender's newest", async () => {
  const [fromBuilder, fromCritic] = [idOf(2), idOf(1)].map(String);
  const { result, asks } = await walkOf({ newest: [fromBuilder, fromCritic], shows: (id) => id !== fromBuilder, position: '2', records: [postAt(1, critic, builder), postAt(2)] });
  assert.deepEqual(result, { pass: { recorded: 0, sent: 0 } });
  assert.deepEqual(asks.filter((ask) => ask.startsWith('show')), [`show ${fromBuilder}`, `show ${fromCritic}`]);
});

test("a view of which the board shows the recorder no sender's newest message is refused as bad-view, and the board's records are not read", async () => {
  const kept = idOf(1).toString();
  const log = { asks: [], lines: [] };
  await assert.rejects(walkOf({ newest: [kept], shows: () => false, records: [postAt(2)] }, log), (error) => refusedAs('bad-view')(error) && error.message.includes(FILE) && error.message.includes(kept));
  assert.deepEqual([reads(log.asks), log.lines], [[], []]);
});

test('a view that holds no message is taken as the board\'s, and read from the board\'s start', async () => {
  const { asks } = await walkOf({ records: [postAt(1)] });
  assert.deepEqual(asks.filter((ask) => ask.startsWith('show')), []);
  assert.deepEqual(reads(asks), ['records undefined', 'records 1']);
});

test("a show the board refuses other than as unknown-message fails the recorder, and is not taken for another board's view", async () => {
  const failing = walkOf({ newest: [idOf(1).toString()], fail: { show: () => new BoardRefusal('no-board', 'the board went away') } });
  await assert.rejects(failing, refusedAs('no-board'));
});

test("a position the board refuses is the view's: refused as bad-view, naming the view", async () => {
  const failing = walkOf({ position: 'elsewhere', fail: { records: () => new BoardRefusal('bad-position', 'not a position of this board') } });
  await assert.rejects(failing, (error) => refusedAs('bad-view')(error) && error.message.includes(FILE) && error.message.includes('not a position of this board'));
});

test('a pass with a trace receiver sends the queued spans oldest first, at most SPANS_PER_SEND to a request, and marks each request\'s spans sent once it went through', async () => {
  const records = Array.from({ length: SPANS_PER_SEND + 1 }, (_, index) => postAt(index + 1));
  const { result, asks, view } = await walkOf({ records, sending: true });
  assert.deepEqual(result, { pass: { recorded: records.length, sent: records.length } });
  assert.deepEqual(asks.filter((ask) => /^(send|sent|unsent)/.test(ask)), ['unsent', `send ${SPANS_PER_SEND}`, `sent ${SPANS_PER_SEND}`, 'unsent', 'send 1', 'sent 1', 'unsent']);
  assert.deepEqual(view.queued, []);
});

test('a pass sends each queued span once, and ends its sending when the view gives again a span it tried to send, so it ends whatever the view\'s `sent` answer does', async () => {
  const records = [postAt(1), postAt(2)];
  const { result, asks } = await walkOf({ records, sending: true, keepsQueued: true });
  assert.deepEqual(result, { pass: { recorded: 2, sent: 2 } });
  assert.deepEqual(asks.filter((ask) => /^(send|sent|unsent)/.test(ask)), ['unsent', 'send 2', 'sent 2', 'unsent']);
});

test('a send that fails is said, and its spans are not marked sent, so they wait in the view for the next pass', async () => {
  const records = [postAt(1), postAt(2)];
  const { result, asks, lines, view } = await walkOf({ records, sending: true, fail: { send: () => new Error('the receiver is down') } });
  assert.deepEqual(result, { pass: { recorded: 2, sent: 0 } });
  assert.deepEqual(lines.at(-1), { spans: { failed: 'the receiver is down' } });
  assert.deepEqual(asks.filter((ask) => /^sent/.test(ask)), []);
  assert.deepEqual(view.queued.map(({ id }) => id), records.map(({ id }) => id.toString()));
});

test('a recorder with no trace receiver leaves every span queued in the view, and one given a receiver sends what the view holds queued, though its pass recorded nothing', async () => {
  const without = await walkOf({ records: [postAt(1)] });
  assert.deepEqual(without.asks.filter((ask) => /^(send|sent|unsent)/.test(ask)), []);
  const later = await walkOf({ queued: without.view.queued, position: '1', sending: true, records: [postAt(1)] });
  assert.deepEqual(later.result, { pass: { recorded: 0, sent: 1 } });
});

test('a watching recorder says each pass that recorded something, goes on past a board it cannot reach, and says it stopped', async () => {
  const { result, lines } = await walkOf({ records: [postAt(1)], watching: true, passes: 3, fail: { records: (count) => (count === 1 ? new BoardRefusal('no-board', 'the board went away') : undefined) } });
  assert.deepEqual(result, { stopped: WHERE });
  assert.deepEqual(lines, [{ recording: WHERE, view: FILE }, { refused: 'no-board', why: 'the board went away' }, { pass: { recorded: 1, sent: 0 } }]);
});

test('a recorder that is not watching fails on a board it cannot reach', async () => {
  await assert.rejects(walkOf({ fail: { records: () => new BoardRefusal('no-board', 'the board went away') } }), refusedAs('no-board'));
});
