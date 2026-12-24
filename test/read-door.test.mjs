import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal, ofOneMessage } from '../src/refusal.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { readForReceiver, readWhatWasShown } from '../src/receiver/read-door.mjs';
import { READ } from '../src/receiver/commands.mjs';
import { runSingleCommand } from '../src/command.mjs';
import { timingOf } from '../src/timing.mjs';
import { harnessEvent, recordingOf } from './support/values/harness-events.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

/** When the harness made the event a door is run for, as the door's process started. */
const EVENT_MADE = 1797968924408;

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
  const outcome = await readWhatWasShown({ port: board.port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(prompt) });
  assert.deepEqual(outcome, { read: [first.id.toString(), second.id.toString()], queued: [], refused: [] });
  assert.deepEqual(board.reads, [[first.id.toString(), 'run/critic'], [second.id.toString(), 'run/critic']]);
});

test('a prompt holding no frame marks nothing read', async () => {
  const board = boardRefusing();
  const unframed = messageSaying('never handed over');
  const prompt = `what about ${unframed.id} on thread ${unframed.thread} from ${builder}?`;
  assert.deepEqual(await readWhatWasShown({ port: board.port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(prompt) }), { read: [], queued: [], refused: [] });
  assert.deepEqual(board.reads, []);
});

test('a frame the board refuses to mark read, such as one sent to another member, is reported refused and the others are still read', async () => {
  const [theirs, mine] = [messageSaying('for someone else'), messageSaying('for me')];
  const board = boardRefusing({ [theirs.id.toString()]: ofOneMessage(new BoardRefusal('not-granted', 'sent to someone else')) });
  const outcome = await readWhatWasShown({ port: board.port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(`${framed(theirs, { reader: critic })}\n${framed(mine, { reader: critic })}`) });
  assert.deepEqual(outcome, { read: [mine.id.toString()], queued: [], refused: [{ id: theirs.id.toString(), refused: 'not-granted' }] });
});

for (const code of ['no-credential', 'not-granted']) {
  test(`a refusal of the door rather than of a message refuses the whole read, as where the credential is refused ${code}`, async () => {
    const [first, second] = [messageSaying('one'), messageSaying('two')];
    const refusal = new BoardRefusal(code, 'the credential is refused');
    const board = boardRefusing({ [first.id.toString()]: refusal, [second.id.toString()]: refusal });
    await assert.rejects(readWhatWasShown({ port: board.port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(`${framed(first, { reader: critic })}\n${framed(second, { reader: critic })}`) }), (error) => error === refusal);
  });
}

test('an error that is not a refusal is not taken for one', async () => {
  const port = { markRead: async () => { throw new Error('disk on fire'); } };
  await assert.rejects(readWhatWasShown({ port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(framed(messageSaying('x'), { reader: critic })) }), /disk on fire/);
});

test('a read the board holds for later is reported queued, apart from the reads it recorded', async () => {
  const [later, now] = [messageSaying('recorded later'), messageSaying('recorded now')];
  const board = boardRefusing({}, [later.id.toString()]);
  const outcome = await readWhatWasShown({ port: board.port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(`${framed(later, { reader: critic })}\n${framed(now, { reader: critic })}`) });
  assert.deepEqual(outcome, { read: [now.id.toString()], queued: [later.id.toString()], refused: [] });
});

test("a receiver's read step reports an input its row's event does not give, and a read that throws, instead of refusing or throwing", async () => {
  const malformed = await readForReceiver({ port: boardRefusing({}).port, member: critic, harness: HARNESS_ROWS.claude, input: 'not json' });
  assert.deepEqual([malformed.read, malformed.queued, malformed.refused, typeof malformed.readFailed], [[], [], [], 'string']);
  const port = { markRead: async () => { throw new Error('disk on fire'); } };
  const failed = await readForReceiver({ port, member: critic, harness: HARNESS_ROWS.claude, input: claudeEvent(framed(messageSaying('x'), { reader: critic })) });
  assert.deepEqual(failed, { read: [], queued: [], refused: [], readFailed: 'disk on fire' });
});

/** A row that reads its prompt-side text from the transcript its event names, held in `files` by path. */
const transcriptRow = { ...HARNESS_ROWS.pi, read: { by: 'transcript' } };
const agyEvent = (fields) => JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'c', artifactDirectoryPath: '/conversations/c', ...fields });
const transcriptLines = (steps) => steps.map((step) => `${JSON.stringify(step)}\n`).join('');
/** The record of how far the board was told of reads, which the row keeps in the conversation's folder. */
const READ_THROUGH = '/conversations/c/scratch/agent-board-read-through.json';
/** Files held by path, read and written as a door's file effects; a missing one reads as ENOENT. */
const filesHeld = (files) => ({
  readFile: async (path) => {
    if (!Object.hasOwn(files, path)) throw Object.assign(new Error(`no such file ${path}`), { code: 'ENOENT' });
    return files[path];
  },
  writeFile: async (path, text) => { files[path] = text; },
});
const wake = (message) => `<SYSTEM_MESSAGE>\r\n${framed(message, { reader: critic }).replaceAll('\n', '\r\n')}\r\n</SYSTEM_MESSAGE>`;
const twoCalls = (seenBefore, shown) => transcriptLines([
  { step_index: 0, type: 'SYSTEM_MESSAGE', content: wake(seenBefore) },
  { step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok' },
  { step_index: 2, type: 'SYSTEM_MESSAGE', content: wake(shown) },
  { step_index: 3, type: 'PLANNER_RESPONSE' },
]);

test('a read of a transcript marks read each message framed in what the call showed since the board was last told of reads, then records it told up to the call\'s response', async () => {
  const [seenBefore, shown] = [messageSaying('shown to an earlier call'), messageSaying('shown to this call')];
  const files = { '/transcripts/c.jsonl': twoCalls(seenBefore, shown), [READ_THROUGH]: JSON.stringify({ readThrough: 1 }) };
  const board = boardRefusing();
  const outcome = await readWhatWasShown({ port: board.port, member: critic, harness: transcriptRow, input: agyEvent({ transcriptPath: '/transcripts/c.jsonl', initialNumSteps: 3 }), ...filesHeld(files) });
  assert.deepEqual(outcome, { read: [shown.id.toString()], queued: [], refused: [] });
  assert.deepEqual(board.reads, [[shown.id.toString(), 'run/critic']]);
  assert.deepEqual(JSON.parse(files[READ_THROUGH]), { readThrough: 3 });
});

test('a read of a transcript whose record is missing or damaged reads from its first step, so a lost record costs only reads made again', async () => {
  const [seenBefore, shown] = [messageSaying('shown to an earlier call'), messageSaying('shown to this call')];
  for (const record of [undefined, 'not json', JSON.stringify({ readThrough: 'two' })]) {
    const files = { '/transcripts/c.jsonl': twoCalls(seenBefore, shown), ...(record === undefined ? {} : { [READ_THROUGH]: record }) };
    const board = boardRefusing();
    await readWhatWasShown({ port: board.port, member: critic, harness: transcriptRow, input: agyEvent({ transcriptPath: '/transcripts/c.jsonl', initialNumSteps: 3 }), ...filesHeld(files) });
    assert.deepEqual(board.reads.map(([id]) => id), [seenBefore.id.toString(), shown.id.toString()], String(record));
    assert.deepEqual(JSON.parse(files[READ_THROUGH]), { readThrough: 3 });
  }
});

test('a read of a transcript the board does not answer leaves the record where it was, so the next call shows its frames again', async () => {
  const shown = messageSaying('shown to this call');
  const files = { '/transcripts/c.jsonl': twoCalls(messageSaying('before'), shown), [READ_THROUGH]: JSON.stringify({ readThrough: 1 }) };
  const port = { markRead: async () => { throw new Error('the board cannot be reached'); } };
  await assert.rejects(readWhatWasShown({ port, member: critic, harness: transcriptRow, input: agyEvent({ transcriptPath: '/transcripts/c.jsonl', initialNumSteps: 3 }), ...filesHeld(files) }), /cannot be reached/);
  assert.deepEqual(JSON.parse(files[READ_THROUGH]), { readThrough: 1 });
});

test('a read of a transcript the board refuses for one message is answered, and moves the record on', async () => {
  const shown = messageSaying('shown to this call');
  const files = { '/transcripts/c.jsonl': twoCalls(messageSaying('before'), shown), [READ_THROUGH]: JSON.stringify({ readThrough: 1 }) };
  const board = boardRefusing({ [shown.id.toString()]: ofOneMessage(new BoardRefusal('not-found', 'no such message')) });
  const outcome = await readWhatWasShown({ port: board.port, member: critic, harness: transcriptRow, input: agyEvent({ transcriptPath: '/transcripts/c.jsonl', initialNumSteps: 3 }), ...filesHeld(files) });
  assert.deepEqual(outcome.refused, [{ id: shown.id.toString(), refused: 'not-found' }]);
  assert.deepEqual(JSON.parse(files[READ_THROUGH]), { readThrough: 3 });
});

test('a read of a transcript refuses an event without a transcriptPath, an initialNumSteps or the conversation\'s folder, and a transcript it cannot read, marking nothing', async () => {
  const board = boardRefusing();
  const files = filesHeld({ '/t.jsonl': '' });
  const events = [
    agyEvent({ initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/t.jsonl' }),
    agyEvent({ transcriptPath: 3, initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/missing.jsonl', initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 1, artifactDirectoryPath: undefined }),
    agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 1, artifactDirectoryPath: '' }),
    '[]',
    'not json',
    '',
  ];
  for (const input of events) {
    await assert.rejects(readWhatWasShown({ port: board.port, member: critic, harness: transcriptRow, input, ...files }), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation', input);
  }
  assert.deepEqual(board.reads, []);
});

test("a receiver's read step reports a transcript whose line is not a step instead of refusing", async () => {
  const outcome = await readForReceiver({ port: boardRefusing().port, member: critic, harness: transcriptRow, input: agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 1 }), ...filesHeld({ '/t.jsonl': 'not a step\n' }) });
  assert.deepEqual([outcome.read, typeof outcome.readFailed], [[], 'string']);
});

/** The harness process `board-read` runs under, as its door reads it. */
const READING_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });

/** What `board-read` reaches: a board that marks every read and records each turn event in `turns`, or fails to with `turnFailure`, and the event on standard input. */
function readDoorReaching(stdin, { turnFailure } = {}) {
  const board = boardRefusing();
  const turns = [];
  const port = {
    ...board.port,
    recordLayer: async (member, { kind, session, at, harness }) => {
      if (turnFailure !== undefined) throw turnFailure;
      turns.push([member.toString(), kind, session.toString(), at, harness]);
    },
  };
  const io = { readStdin: async () => stdin, port: async () => port, board: async () => ({ port, timing: timingOf(undefined, virtualClock()) }), harnessProcess: async () => READING_PROCESS, eventTime: async () => EVENT_MADE };
  return { io, reads: board.reads, turns };
}

test("board-read records the turn its prompt event starts beside its read, claimed by the harness process it runs under, and a turn event it cannot record, refused or failed, is reported as turnFailed with its read still made", async () => {
  const shown = messageSaying('shown');
  const prompt = framed(shown, { reader: critic });
  const run = (reaches) => runSingleCommand('board-read', READ, ['--as', 'run/critic', '--harness', 'codex'], reaches.io, { forHarness: true });
  const recorded = readDoorReaching(harnessEvent('codex', 'UserPromptSubmit', { prompt }));
  const { exitCode, value } = await run(recorded);
  assert.deepEqual([exitCode, value, recorded.turns], [0, { read: [shown.id.toString()], queued: [], refused: [] }, [['run/critic', 'turn-started', recordingOf('codex', 'UserPromptSubmit').event.session_id, EVENT_MADE, READING_PROCESS]]]);
  const cases = {
    'a session the event does not give': [harnessEvent('codex', 'UserPromptSubmit', { prompt, session_id: undefined }), {}, /session_id/],
    'a board that fails to record it': [harnessEvent('codex', 'UserPromptSubmit', { prompt }), { turnFailure: new TypeError('disk on fire') }, /disk on fire/],
  };
  for (const [name, [stdin, options, why]] of Object.entries(cases)) {
    const reaches = readDoorReaching(stdin, options);
    const outcome = await run(reaches);
    assert.deepEqual([outcome.exitCode, outcome.value.read, reaches.reads], [0, [shown.id.toString()], [[shown.id.toString(), 'run/critic']]], name);
    assert.match(outcome.value.turnFailed ?? '', why, name);
  }
});
