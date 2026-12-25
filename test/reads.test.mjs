import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { afterReadAnswered, afterRequestEvent, armsReceiver, NOTHING_READ_YET, readOf } from '../src/receiver/reads.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

const [critic, builder] = [MemberId.parse('run/critic'), MemberId.parse('run/builder')];
const messageSaying = (text) => {
  const id = BoardId.fresh(systemClock);
  return { id, from: builder, thread: id, text, verifiedBy: 'credential' };
};
const frameFor = (message) => framed(message, { reader: critic });
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const textOf = async (harness, input, effects) => (await readOf(harness, input, effects)).text;
/** pi's recorded user message_start, its message's content replaced by `content`. */
const piMessage = (content, role = 'user') => harnessEvent('pi', 'message_start', { message: { role, content, timestamp: 1 } });

test("CAP3 claude's and codex's prompt-side events carry what is read in their JSON input's prompt", async () => {
  const event = JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'the text' });
  assert.equal(await textOf(HARNESS_ROWS.claude, event), 'the text');
  assert.equal(await textOf(HARNESS_ROWS.codex, event), 'the text');
});

/** pi's `context` event: the conversation a model request carries, as `messages`. */
const piContext = (messages) => JSON.stringify({ type: 'context', messages });

test("what pi's model was shown is every message of the conversation its request carried, each message's text parts one to a line, whatever its role", async () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'first' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'text', text: 'second' }], timestamp: 1 },
    { role: 'assistant', content: [{ type: 'text', text: 'OK' }, { type: 'toolCall', id: 't', name: 'bash', arguments: {} }], stopReason: 'toolUse', timestamp: 2 },
    { role: 'toolResult', toolCallId: 't', toolName: 'bash', content: [{ type: 'text', text: 'done' }], isError: false, timestamp: 3 },
    { role: 'user', content: 'said plainly', timestamp: 4 },
  ];
  assert.equal(await textOf(HARNESS_ROWS.pi, piContext(messages)), 'first\nsecond\nOK\ndone\nsaid plainly');
});

test("pi's read refuses a request that is not a conversation, a list of messages", async () => {
  for (const input of ['', 'not json', '{}', piContext('x')]) await assert.rejects(readOf(HARNESS_ROWS.pi, input), refusedAs('bad-invocation'), input);
});

test("a message pi's model was shown is read for its text wherever pi keeps it, a summary's included, and one of a shape the board does not know gives none, as pi lets an extension add roles", async () => {
  const messages = [
    { role: 'compactionSummary', summary: 'what came before', tokensBefore: 10, timestamp: 1 },
    { role: 'custom', customType: 'note', content: 'a note', display: true, timestamp: 2 },
    { role: 'someExtensionsRole', payload: { text: 'not shown as text' }, timestamp: 3 },
    { role: 'user', content: 3, timestamp: 4 },
    null,
  ];
  assert.equal(await textOf(HARNESS_ROWS.pi, piContext(messages)), 'what came before\na note');
});

const [one, two] = [messageSaying('one'), messageSaying('two')];
/** A user message of pi's conversation whose text is `text`. */
const piUser = (text) => ({ role: 'user', content: text, timestamp: 1 });
/** pi's request event, carrying a conversation of `messages`. */
const piRequestOf = (...messages) => ({ name: 'context', input: piContext(messages) });
const piRequest = (message) => piRequestOf(piUser(frameFor(message)));
const piAnswer = (stopReason, role = 'assistant') => ({ name: 'message_end', input: JSON.stringify({ type: 'message_end', message: { role, content: [], stopReason, timestamp: 1 } }) });
/** Folds `events` from nothing kept, giving what each event read; an event `{ answer }` is the board's answer to the last read. */
const readsAfter = (events) => {
  let reading = NOTHING_READ_YET;
  return events.map((event) => {
    if ('answer' in event) {
      reading = afterReadAnswered(reading, event.answer);
      return undefined;
    }
    const step = afterRequestEvent(HARNESS_ROWS.pi, reading, event);
    reading = step.reading;
    return step.read;
  });
};
const answered = (read, queued = [], refused = [], kept = []) => ({ answer: { read: read.map(String), queued: queued.map(String), refused: refused.map((id) => ({ id: String(id), refused: 'unknown-message' })), kept: kept.map(String) } });

test("CAP3 pi's request is read once its model answers it: an assistant message that ends stopped, at its length or calling a tool", () => {
  for (const reason of ['stop', 'length', 'toolUse']) assert.deepEqual(readsAfter([piRequest(one), piAnswer(reason)]), [undefined, piRequest(one).input], reason);
});

test("pi's request is kept, unread, past an answer that ended aborted, failed or unfinished, or a message of another role, and read by the next answer", () => {
  for (const unanswered of [piAnswer('aborted'), piAnswer('error'), piAnswer('pending'), piAnswer('stop', 'user'), { name: 'message_end', input: 'not json' }]) {
    assert.deepEqual(readsAfter([piRequest(one), unanswered, piAnswer('stop')]), [undefined, undefined, piRequest(one).input], unanswered.input);
  }
});

test("an answer with no request kept before it reads nothing, so a second answer to one request reads nothing again", () => {
  assert.deepEqual(readsAfter([piAnswer('stop')]), [undefined]);
  assert.deepEqual(readsAfter([piRequest(one), piAnswer('toolUse'), piAnswer('stop')]), [undefined, piRequest(one).input, undefined]);
});

test("a later request replaces the one kept, so an answer reads the conversation of the request it answers", () => {
  assert.deepEqual(readsAfter([piRequest(one), piAnswer('aborted'), piRequest(two), piAnswer('stop')]), [undefined, undefined, undefined, piRequest(two).input]);
});

test("an answer reads only the messages of its request that frame a message the board has not answered a read for, recorded, queued or refused, and nothing where none does", () => {
  const [plain, first, second] = [piUser('no message here'), piUser(frameFor(one)), piUser(frameFor(two))];
  const reads = readsAfter([
    piRequestOf(plain), piAnswer('stop'),
    piRequestOf(plain, first), piAnswer('toolUse'), answered([one.id]),
    piRequestOf(plain, first, second), piAnswer('toolUse'), answered([], [two.id]),
    piRequestOf(plain, first, second), piAnswer('stop'),
  ]);
  assert.deepEqual([reads[1], reads[3], reads[6], reads[9]], [undefined, piRequestOf(first).input, piRequestOf(second).input, undefined]);
  assert.deepEqual(readsAfter([piRequest(one), piAnswer('stop'), answered([], [], [one.id]), piRequest(one), piAnswer('stop')]).at(-1), undefined);
});

test("a request that holds no conversation is read as it is, so the read door refuses it", () => {
  assert.deepEqual(readsAfter([{ name: 'context', input: '{"type":"context"}' }, piAnswer('stop')]), [undefined, '{"type":"context"}']);
});

test("a read whose door gave no answer moves nothing, so the next answer asks for it again", () => {
  assert.deepEqual(readsAfter([piRequest(one), piAnswer('toolUse'), piRequest(one), piAnswer('stop')]), [undefined, piRequest(one).input, undefined, piRequest(one).input]);
});

test("a read the door kept for the board to answer later is not asked for again by a later answer, as the kept reads ask for it", () => {
  assert.deepEqual(readsAfter([piRequest(one), piAnswer('stop'), answered([], [], [], [one.id]), piRequest(one), piAnswer('stop')]).at(-1), undefined);
});

test('a row that reads on its prompt event keeps no request and reads nothing on its events', () => {
  assert.deepEqual(afterRequestEvent(HARNESS_ROWS.claude, NOTHING_READ_YET, { name: 'Stop', input: '{}' }), { reading: NOTHING_READ_YET });
});

test("a pi message of any role but the user's, such as the system prompt pi 1.10.0 enters first, arms no receiver", () => {
  assert.equal(armsReceiver(HARNESS_ROWS.pi, piMessage([{ type: 'text', text: 'the model said this' }], 'assistant')), false);
  assert.equal(armsReceiver(HARNESS_ROWS.pi, harnessEvent('pi', 'message_start-system')), false);
  assert.equal(armsReceiver(HARNESS_ROWS.pi, harnessEvent('pi', 'message_start')), true);
});

test('every event a door runs the receiver on arms it, for a row that names no arming event', () => {
  for (const name of ['claude', 'codex', 'agy']) assert.equal(armsReceiver(HARNESS_ROWS[name], JSON.stringify({ hook_event_name: 'SessionStart' })), true, name);
});

test("CAP3 agy's event names the transcript what is read comes from, and the steps the model call showed since the board was last told of reads are that text", async () => {
  const event = JSON.stringify({ hookEventName: 'PostInvocation', transcriptPath: '/t.jsonl', initialNumSteps: 2, artifactDirectoryPath: '/c' });
  const transcript = ['{"step_index":0,"type":"USER_INPUT","content":"typed"}', '{"step_index":1,"type":"SYSTEM_MESSAGE","content":"woken"}'].join('\n');
  const files = [];
  const readFile = async (path) => {
    files.push(path);
    if (path === '/t.jsonl') return transcript;
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  };
  assert.equal(await textOf(HARNESS_ROWS.agy, event, { readFile }), 'typed\nwoken');
  assert.deepEqual(files.sort(), ['/c/scratch/agent-board-read-through.json', '/t.jsonl']);
});

test('a prompt-side event whose input is not what its row reads is refused as a bad invocation', async () => {
  for (const input of ['not json', '[]', '{"prompt":3}']) await assert.rejects(readOf(HARNESS_ROWS.claude, input), refusedAs('bad-invocation'), input);
});

test('an event that carries no prompt, such as a session starting, has nothing to read', async () => {
  assert.equal(await textOf(HARNESS_ROWS.claude, JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' })), '');
  assert.equal(await textOf(HARNESS_ROWS.claude, ''), '', 'a receiver started by hand, with nothing on its input');
});

/** An agy model call's event, naming its transcript and conversation folder as `fields` give them. */
const agyEvent = (fields) => JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'c', artifactDirectoryPath: '/conversations/c', ...fields });
/** Where agy's row keeps how far the board was told of reads, in the conversation's folder. */
const READ_THROUGH = '/conversations/c/scratch/agent-board-read-through.json';
/** Files held by path, read and written as a door's file effects; a missing one reads as ENOENT. */
const filesHeld = (files) => ({
  readFile: async (path) => {
    if (!Object.hasOwn(files, path)) throw Object.assign(new Error(`no such file ${path}`), { code: 'ENOENT' });
    return files[path];
  },
  writeFile: async (path, text) => { files[path] = text; },
});
const stepsOf = (contents) => contents.map((content, step_index) => `${JSON.stringify({ step_index, type: 'SYSTEM_MESSAGE', content })}\n`).join('');

test("agy's read is what the call showed since the board was last told of reads, and once kept it records the call's steps told", async () => {
  const files = { '/t.jsonl': stepsOf(['seen before', 'ok', 'shown now', 'answer']), [READ_THROUGH]: JSON.stringify({ readThrough: 1 }) };
  const reading = await readOf(HARNESS_ROWS.agy, agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 3 }), filesHeld(files));
  assert.equal(reading.text.includes('seen before'), false);
  assert.equal(reading.text.includes('shown now'), true);
  assert.deepEqual(JSON.parse(files[READ_THROUGH]), { readThrough: 1 }, 'nothing is recorded told before the reads are kept');
  await reading.kept();
  assert.deepEqual(JSON.parse(files[READ_THROUGH]), { readThrough: 3 });
});

test("agy's read whose record is missing or damaged reads from the first step, so a lost record costs only reads made again", async () => {
  for (const record of [undefined, 'not json', JSON.stringify({ readThrough: 'two' })]) {
    const files = { '/t.jsonl': stepsOf(['seen before', 'ok', 'shown now', 'answer']), ...(record === undefined ? {} : { [READ_THROUGH]: record }) };
    const { text } = await readOf(HARNESS_ROWS.agy, agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 3 }), filesHeld(files));
    assert.equal(text.includes('seen before'), true, String(record));
  }
});

test("agy's read refuses an event without a transcriptPath, an initialNumSteps or the conversation's folder, a transcript it cannot read, and one whose line is not a step", async () => {
  const files = filesHeld({ '/t.jsonl': '', '/not-steps.jsonl': 'not a step\n' });
  const events = [
    agyEvent({ initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/t.jsonl' }),
    agyEvent({ transcriptPath: 3, initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/missing.jsonl', initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/not-steps.jsonl', initialNumSteps: 1 }),
    agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 1, artifactDirectoryPath: undefined }),
    agyEvent({ transcriptPath: '/t.jsonl', initialNumSteps: 1, artifactDirectoryPath: '' }),
    '[]',
    'not json',
    '',
  ];
  for (const input of events) await assert.rejects(readOf(HARNESS_ROWS.agy, input, files), refusedAs('bad-invocation'), input);
});
