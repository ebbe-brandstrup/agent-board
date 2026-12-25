import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { idleEntries } from '../src/agy/idle.mjs';
import { EMPTY_TURN_RECORD, withPrompt } from '../src/turn-record.mjs';
import { TURN_SOURCES } from '../src/turns/sources.mjs';

const typed = (text) => ({ text, typed: true });
const goingOn = (...prompts) => [{ id: '4', prompts, reply: undefined, ended: undefined }];
const { agy, claude } = TURN_SOURCES;

test("a prompt event of agy's shows what was typed in the turn that goes on and the record does not hold, each as often as it was typed, and nothing agy told its model", () => {
  const held = withPrompt(EMPTY_TURN_RECORD, { id: 'M1'.padStart(26, '0'), turn: '4', text: 'go on' });
  const turns = goingOn(typed('go on'), { text: 'a task ended', typed: false }, typed('go on'), typed('and npm'));
  assert.deepEqual(agy.prompts({}, turns, held), ['go on', 'and npm']);
  assert.equal(agy.turn({}, turns), '4');
});

test("a turn of agy's that began before its prompt is in the transcript is the one its event is of, and shows no prompt", () => {
  assert.deepEqual([agy.turn({}, goingOn()), agy.prompts({}, goingOn(), EMPTY_TURN_RECORD)], ['4', []]);
});

test("a model call of agy's begins a turn only where it is the turn's first", () => {
  assert.deepEqual([0, 1].map((invocationNum) => agy.begins({ invocationNum })), [true, false]);
});

test("agy's idleness is looked at before the steps, so a turn begun between the two goes on, and its starts are none where none are kept", async () => {
  const looked = [];
  const missing = Object.assign(new Error('no such file'), { code: 'ENOENT' });
  const io = {
    entriesOf: () => async () => { looked.push('steps'); return [{ step_index: 2 }]; },
    agyIdle: () => async () => { looked.push('idle'); return [{ idleAt: 2 }]; },
    readFile: async (file) => { if (file.startsWith('/kept')) return '[1]'; throw missing; },
  };
  assert.deepEqual(await agy.entries({ artifactDirectoryPath: '/kept', conversationId: 'c' }, io)(), [{ step_index: 2 }, { starts: [1], conversation: 'c' }, { idleAt: 2 }]);
  assert.deepEqual(looked, ['idle', 'steps']);
  assert.deepEqual((await agy.entries({ artifactDirectoryPath: '/none', conversationId: 'c' }, io)())[1], { starts: [], conversation: 'c' });
});

test("agy is idle in a conversation where its list says so, though a command there still runs in the background, as the board's receiver does", () => {
  const listed = { status: 'CASCADE_RUN_STATUS_IDLE', not_fully_idle: 1, step_count: 4 };
  assert.deepEqual(idleEntries(listed), [{ idleAt: 4 }]);
  for (const other of [undefined, { ...listed, status: 'CASCADE_RUN_STATUS_RUNNING' }]) assert.deepEqual(idleEntries(other), []);
});

test("a prompt event of Claude Code's shows its prompt as it was typed, and an event with none shows none", () => {
  assert.deepEqual(claude.prompts({ prompt: '\n\n<pasted_content id="1">\na\n</pasted_content id="1">\n' }), ['a']);
  assert.deepEqual(claude.prompts({}), []);
});
