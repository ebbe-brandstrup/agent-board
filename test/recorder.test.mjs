import { virtualClock } from './support/values/clock.mjs';
import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { recordBoard } from '../src/recorder/recording.mjs';
import { openView } from '../src/recorder/view.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { systemClock } from '../src/system-clock.mjs';

const [builder, critic, recorder] = ['run/builder', 'run/critic', 'run/recorder'].map((id) => MemberId.parse(id));
const newScratch = scratchFolders('board-recorder-');
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const at = (second) => `2026-11-27T10:00:0${second}.000Z`;
const postAt = (second, replyTo) => newPost({ id: BoardId.fresh(systemClock), from: builder, to: critic, text: `at ${second}`, verifiedBy: 'grants-alone', at: at(second), replyTo, threadOf: () => replyTo });

/**
 * A board in memory giving `records` two at a time from a position that counts them, as a board
 * gives some of its records at each read; `calls` lists each operation asked of it.
 */
function boardHolding(records, { mayPost = false, shows = () => true, failRead } = {}) {
  const calls = [];
  const port = {
    mayPost: async (member) => {
      calls.push(['mayPost', member.toString()]);
      return mayPost;
    },
    show: async (reader, id) => {
      calls.push(['show', id.toString()]);
      if (!shows(id.toString())) throw new BoardRefusal('unknown-message', 'no such message');
      return {};
    },
    records: async (reader, { after }) => {
      calls.push(['records', after]);
      const failure = failRead?.();
      if (failure !== undefined) throw failure;
      const from = after === undefined ? 0 : Number(after);
      return { records: records.slice(from, from + 2), position: String(Math.min(from + 2, records.length)) };
    },
  };
  return { port, calls };
}

const recording = async (port, options = {}) => {
  const file = path.join(await newScratch(), 'board.sqlite');
  const lines = [];
  const outcome = await recordBoard({ port, member: recorder, file, where: '/the/board', emit: (line) => lines.push(line), clock: virtualClock(), ...options, file: options.file ?? file });
  return { file, lines, outcome };
};

test('a recorder whose member may post is refused as may-post, and reads nothing', async () => {
  const { port, calls } = boardHolding([], { mayPost: true });
  await assert.rejects(recording(port), refusedAs('may-post'));
  assert.deepEqual(calls, [['mayPost', 'run/recorder']]);
});

test('one pass reads the board until it gives nothing more, says where it records first, and counts the new rows', async () => {
  const first = postAt(1);
  const records = [first, newFact({ fact: 'delivered', about: first.id, by: builder, at: at(1) }), postAt(2), postAt(3), postAt(4)];
  const { port, calls } = boardHolding(records);
  const { file, lines, outcome } = await recording(port);
  assert.deepEqual(lines, [{ recording: '/the/board', view: file }]);
  assert.deepEqual(outcome, { pass: { recorded: 5, sent: 0 } });
  assert.deepEqual(calls.filter(([name]) => name === 'records').map(([, after]) => after), [undefined, '2', '4', '5']);
});

test('a recorder started again goes on from where its view got to, and reads nothing again', async () => {
  const records = [postAt(1), postAt(2), postAt(3)];
  const { port, calls } = boardHolding(records);
  const { file } = await recording(port);
  calls.length = 0;
  const again = await recording(port, { file });
  assert.deepEqual(again.outcome, { pass: { recorded: 0, sent: 0 } });
  assert.deepEqual(calls.filter(([name]) => name === 'records').map(([, after]) => after), ['3']);
});

test("a view whose newest message is from a sender the board no longer shows the recorder is kept, where it shows another sender's newest", async () => {
  const fromCritic = newPost({ id: BoardId.fresh(systemClock), from: critic, to: builder, text: 'from the critic', verifiedBy: 'grants-alone', at: at(1), threadOf: () => undefined });
  const fromBuilder = postAt(2);
  const { port } = boardHolding([fromCritic, fromBuilder]);
  const { file } = await recording(port);
  const { port: narrowed } = boardHolding([fromCritic, fromBuilder], { shows: (id) => id !== fromBuilder.id.toString() });
  assert.deepEqual((await recording(narrowed, { file })).outcome, { pass: { recorded: 0, sent: 0 } });
});

test("a view of which the board shows the recorder no sender's newest message is refused as bad-view, and the board's records are not read", async () => {
  const kept = postAt(1);
  const { port } = boardHolding([kept]);
  const { file } = await recording(port);
  const { port: other, calls } = boardHolding([postAt(2)], { shows: (id) => id !== kept.id.toString() });
  await assert.rejects(recording(other, { file }), refusedAs('bad-view'));
  assert.deepEqual(calls.filter(([name]) => name === 'records'), []);
});

test("each new message's span is sent once, in order, and a send that fails is said and tried again at the next pass", async () => {
  const records = [postAt(1), postAt(2), postAt(3)];
  const { port } = boardHolding(records);
  const bodies = [];
  let failing = true;
  const send = async (body) => {
    if (failing) throw new Error('the receiver is down');
    bodies.push(body);
  };
  const failed = await recording(port, { send });
  assert.deepEqual(failed.outcome, { pass: { recorded: 3, sent: 0 } });
  assert.deepEqual(failed.lines.at(-1), { spans: { failed: 'the receiver is down' } });
  failing = false;
  const again = await recording(port, { send, file: failed.file });
  assert.deepEqual(again.outcome, { pass: { recorded: 0, sent: 3 } });
  const spanIds = bodies.flatMap((body) => body.resourceSpans[0].scopeSpans[0].spans.map(({ attributes }) => attributes.find(({ key }) => key === 'board.message.id').value.stringValue));
  assert.deepEqual(spanIds, records.map(({ id }) => id.toString()));
  assert.equal((await openView(failed.file, { clock: virtualClock() })).unsent(10).length, 0);
});

test('a recorder given a trace receiver after passes without one sends the spans of every message it recorded before', async () => {
  const records = [postAt(1), postAt(2), postAt(3)];
  const { port } = boardHolding(records);
  const without = await recording(port);
  assert.deepEqual(without.outcome, { pass: { recorded: 3, sent: 0 } });
  const bodies = [];
  const later = await recording(port, { send: async (body) => bodies.push(body), file: without.file });
  assert.deepEqual(later.outcome, { pass: { recorded: 0, sent: 3 } });
  const spanIds = bodies.flatMap((body) => body.resourceSpans[0].scopeSpans[0].spans.map(({ attributes }) => attributes.find(({ key }) => key === 'board.message.id').value.stringValue));
  assert.deepEqual(spanIds, records.map(({ id }) => id.toString()));
});

test('a watching recorder says each pass that recorded something, goes on past a board it cannot reach, and says it stopped', async () => {
  const records = [postAt(1)];
  let unreachable = 1;
  const { port } = boardHolding(records, { failRead: () => (unreachable-- > 0 ? new BoardRefusal('no-board', 'the board went away') : undefined) });
  const stop = new AbortController();
  const lines = [];
  const file = path.join(await newScratch(), 'board.sqlite');
  const watching = recordBoard({ port, member: recorder, file, where: '/the/board', watch: 10, clock: virtualClock(), emit: (line) => {
    lines.push(line);
    if (line.pass !== undefined) stop.abort();
  }, signal: stop.signal });
  assert.deepEqual(await watching, { stopped: '/the/board' });
  assert.deepEqual(lines, [{ recording: '/the/board', view: file }, { refused: 'no-board', why: 'the board went away' }, { pass: { recorded: 1, sent: 0 } }]);
});
