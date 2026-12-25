import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { codexTurns } from '../src/turns/codex.mjs';
import { recordingOf } from './support/values/harness-events.mjs';

const read = (entries) => entries.reduce((reader, entry) => (reader.take(entry), reader), codexTurns()).turns();
const event = (type, fields) => ({ type: 'event_msg', payload: { type, turn_id: 't1', ...fields } });
const user = (text) => event('item_completed', { item: { type: 'UserMessage', content: [{ type: 'text', text }] } });

test('A41 a Codex transcript gives each turn with what a person typed, how it ended and its last reply alone, past an end a hook refused, an interrupt, an error of the model and a compaction', () => {
  assert.deepEqual(read(recordingOf('codex', 'transcript').entries).map(({ prompts, reply, ended }) => [prompts, reply, ended]), [
    [[{ text: 'hello', typed: true }], 'reply 1', 'whole'],
    [[{ text: 'plain question', typed: true }], 'reply 2', 'whole'],
    [[{ text: 'refused question', typed: true }], 'reply 4', 'whole'],
    [[{ text: 'HOLD-UNTIL /home/someone/work/ctl/go', typed: true }], undefined, 'cut'],
    [[{ text: 'after the escape', typed: true }], 'reply 5', 'whole'],
    [[{ text: 'please FAIL-TURN', typed: true }], undefined, 'cut'],
    [[{ text: 'after the failure', typed: true }], 'reply 6', 'whole'],
    [[], undefined, 'whole'],
  ]);
});

test('the first message of a turn the queue started was typed by no person, and each that joined it was', () => {
  const turns = read([event('task_started', { turn_attribution: { turn_trigger: 'queue' } }), user('a wake'), user('and this')]);
  assert.deepEqual(turns, [{ id: 't1', prompts: [{ text: 'a wake', typed: false }, { text: 'and this', typed: true }], reply: undefined, ended: undefined }]);
});

test('a turn its user interrupts has ended with the entry that says so, before any other turn starts', () => {
  assert.equal(read([event('task_started', { turn_attribution: { turn_trigger: 'user' } }), user('one'), event('turn_aborted')])[0].ended, 'cut');
});
