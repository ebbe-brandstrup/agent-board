import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal, ofOneMessage } from '../src/refusal.mjs';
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

/** A board that refuses each read in `refusals` with the refusal it holds for the id, and holds for later the reads in `queued`. */
function boardRefusing(refusals = {}, queued = []) {
  const reads = [];
  const port = {
    markRead: async (id, reader) => {
      const refusal = refusals[id.toString()];
      if (refusal !== undefined) throw refusal;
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
  const board = boardRefusing({ [theirs.id.toString()]: ofOneMessage(new BoardRefusal('not-granted', 'sent to someone else')) });
  const outcome = await readFromPrompt({ port: board.port, member: critic, harness: HARNESS_ROWS.pi, input: `${framed(theirs, { reader: critic })}\n${framed(mine, { reader: critic })}` });
  assert.deepEqual(outcome, { read: [mine.id.toString()], queued: [], refused: [{ id: theirs.id.toString(), refused: 'not-granted' }] });
});

for (const code of ['no-credential', 'not-granted']) {
  test(`a refusal of the door rather than of a message refuses the whole read, as where the credential is refused ${code}`, async () => {
    const [first, second] = [messageSaying('one'), messageSaying('two')];
    const refusal = new BoardRefusal(code, 'the credential is refused');
    const board = boardRefusing({ [first.id.toString()]: refusal, [second.id.toString()]: refusal });
    await assert.rejects(readFromPrompt({ port: board.port, member: critic, harness: HARNESS_ROWS.pi, input: `${framed(first, { reader: critic })}\n${framed(second, { reader: critic })}` }), (error) => error === refusal);
  });
}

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

/** A row that reads its prompt-side text from the transcript its event names, held in `files` by path. */
const transcriptRow = { ...HARNESS_ROWS.pi, prompt: { by: 'transcript' } };
const agyEvent = (fields) => JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'c', ...fields });
const transcriptLines = (steps) => steps.map((step) => `${JSON.stringify(step)}\n`).join('');
const readFileFrom = (files) => async (path) => {
  if (!Object.hasOwn(files, path)) throw Object.assign(new Error(`no such file ${path}`), { code: 'ENOENT' });
  return files[path];
};

test('a read of a transcript marks read each message framed in the steps the call newly showed, reading the file the event names', async () => {
  const [seenBefore, shown] = [messageSaying('shown to an earlier call'), messageSaying('shown to this call')];
  const wake = (message) => `<SYSTEM_MESSAGE>\r\n${framed(message, { reader: critic }).replaceAll('\n', '\r\n')}\r\n</SYSTEM_MESSAGE>`;
  const files = {
    '/transcripts/c.jsonl': transcriptLines([
      { step_index: 0, type: 'SYSTEM_MESSAGE', content: wake(seenBefore) },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok' },
      { step_index: 2, type: 'SYSTEM_MESSAGE', content: wake(shown) },
      { step_index: 3, type: 'PLANNER_RESPONSE' },
    ]),
  };
  const board = boardRefusing();
  const outcome = await readFromPrompt({ port: board.port, member: critic, harness: transcriptRow, input: agyEvent({ transcriptPath: '/transcripts/c.jsonl', initialNumSteps: 2 }), readFile: readFileFrom(files) });
  assert.deepEqual(outcome, { read: [shown.id.toString()], queued: [], refused: [] });
  assert.deepEqual(board.reads, [[shown.id.toString(), 'run/critic']]);
});

test('a read of a transcript refuses an event without a transcriptPath or an initialNumSteps, and a transcript it cannot read, marking nothing', async () => {
  const board = boardRefusing();
  const readFile = readFileFrom({ '/t.jsonl': '' });
  const events = [
    agyEvent({ initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/t.jsonl' }),
    agyEvent({ transcriptPath: 3, initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/missing.jsonl', initialNumSteps: 1 }),
    '[]',
    'not json',
    '',
  ];
  for (const input of events) {
    await assert.rejects(readFromPrompt({ port: board.port, member: critic, harness: transcriptRow, input, readFile }), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation', input);
  }
  assert.deepEqual(board.reads, []);
});

test("a receiver's read step reports a transcript whose line is not a step instead of refusing", async () => {
  const readFile = readFileFrom({ '/t.jsonl': 'not a step\n' });
  const outcome = await readForReceiver({ port: boardRefusing().port, member: critic, harness: transcriptRow, input: agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 1 }), readFile });
  assert.deepEqual([outcome.read, typeof outcome.readFailed], [[], 'string']);
});
