import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { readForReceiver, readFromPrompt } from '../src/receiver/read-door.mjs';
import { systemClock } from '../src/system-clock.mjs';

const critic = MemberId.parse('run/critic');
const builder = MemberId.parse('run/builder');
const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: builder, thread: id, text, verifiedBy: 'credential' };
};

/** A board that refuses the reads in `refusals`, by code, and holds for later the reads in `queued`. */
function boardRefusing(refusals = {}, queued = []) {
  const reads = [];
  const port = {
    markRead: async (id, reader) => {
      const code = refusals[id.toString()];
      if (code !== undefined) throw new BoardRefusal(code, `refused ${id}`);
      reads.push([id.toString(), reader.toString()]);
      return { recorded: !queued.includes(id.toString()) };
    },
  };
  return { port, reads };
}

const claudeEvent = (prompt) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt });

test('each message framed in the prompt is marked read by the session’s member, in order', async () => {
  const [first, second] = [messageSaying('one'), messageSaying('two')];
  const board = boardRefusing();
  const prompt = `Stop hook blocking error from command "SessionStart:startup": ${framed(first, { reader: critic })}\n${framed(second, { reader: critic })}`;
  const outcome = await readFromPrompt({ port: board.port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(prompt) });
  assert.deepEqual(outcome, { read: [first.id.toString(), second.id.toString()], queued: [], refused: [] });
  assert.deepEqual(board.reads, [[first.id.toString(), 'run/critic'], [second.id.toString(), 'run/critic']]);
});

test('a prompt holding no frame marks nothing read', async () => {
  const board = boardRefusing();
  const unframed = messageSaying('never handed over');
  const prompt = `what about ${unframed.id} on thread ${unframed.thread} from ${builder}?`;
  assert.deepEqual(await readFromPrompt({ port: board.port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(prompt) }), { read: [], queued: [], refused: [] });
  assert.deepEqual(board.reads, []);
});

test('a frame the board refuses to mark read, such as one sent to another member, is reported refused and the others are still read', async () => {
  const [theirs, mine] = [messageSaying('for someone else'), messageSaying('for me')];
  const board = boardRefusing({ [theirs.id.toString()]: 'not-granted' });
  const outcome = await readFromPrompt({ port: board.port, member: critic, harness: HARNESS_ROWS.pi, input: `${framed(theirs, { reader: critic })}\n${framed(mine, { reader: critic })}` });
  assert.deepEqual(outcome, { read: [mine.id.toString()], queued: [], refused: [{ id: theirs.id.toString(), refused: 'not-granted' }] });
});

test('a refusal that concerns the door rather than a message, such as no credential, refuses the whole read', async () => {
  const [first, second] = [messageSaying('one'), messageSaying('two')];
  const board = boardRefusing({ [first.id.toString()]: 'no-credential', [second.id.toString()]: 'no-credential' });
  await assert.rejects(readFromPrompt({ port: board.port, member: critic, harness: HARNESS_ROWS.pi, input: `${framed(first, { reader: critic })}\n${framed(second, { reader: critic })}` }), (error) => error instanceof BoardRefusal && error.code === 'no-credential');
});

test('an error that is not a refusal is not taken for one', async () => {
  const port = { markRead: async () => { throw new Error('disk on fire'); } };
  await assert.rejects(readFromPrompt({ port, member: critic, harness: HARNESS_ROWS.pi, input: framed(messageSaying('x'), { reader: critic }) }), /disk on fire/);
});

test('a read the board holds for later is reported queued, apart from the reads it recorded', async () => {
  const [later, now] = [messageSaying('recorded later'), messageSaying('recorded now')];
  const board = boardRefusing({}, [later.id.toString()]);
  const outcome = await readFromPrompt({ port: board.port, member: critic, harness: HARNESS_ROWS.pi, input: `${framed(later, { reader: critic })}\n${framed(now, { reader: critic })}` });
  assert.deepEqual(outcome, { read: [now.id.toString()], queued: [later.id.toString()], refused: [] });
});

test("a receiver's read step reports an input its row's event does not give, and a read that throws, instead of refusing or throwing", async () => {
  const malformed = await readForReceiver({ port: boardRefusing({}).port, member: critic, harness: HARNESS_ROWS.claude, input: 'not json' });
  assert.deepEqual([malformed.read, malformed.queued, malformed.refused, typeof malformed.readFailed], [[], [], [], 'string']);
  const port = { markRead: async () => { throw new Error('disk on fire'); } };
  const failed = await readForReceiver({ port, member: critic, harness: HARNESS_ROWS.pi, input: framed(messageSaying('x'), { reader: critic }) });
  assert.deepEqual(failed, { read: [], queued: [], refused: [], readFailed: 'disk on fire' });
});
