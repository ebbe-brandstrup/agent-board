import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { receiverCommand, stopInstruction } from '../src/agy/receiver-command.mjs';
import { stopDecision } from '../src/agy/stop.mjs';

const at = (armed, prompts) => ({ armed, prompts });
const THIS_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const ANOTHER_PROCESS = Object.freeze({ ...THIS_PROCESS, pid: 4343 });
const here = { conversation: 'conversation-b', harness: THIS_PROCESS };
const presentFor = (session, harness = THIS_PROCESS) => ({ present: true, session, harness });
const ABSENT = { present: false };

test('Stop sends the agent back nowhere the member is present for its own conversation', () => {
  for (const last of [undefined, at('r1', 1), at('r2', 1)]) assert.equal(stopDecision({ presence: presentFor('conversation-b'), here, now: at('r2', 1), last }), 'nothing', JSON.stringify(last));
});

test('Stop sends the agent back where the member is present for another conversation of its own agy process, which a fork or a clear left behind', () => {
  assert.equal(stopDecision({ presence: presentFor('conversation-a'), here, now: at('r1', 1), last: undefined }), 'start');
  assert.equal(stopDecision({ presence: presentFor('conversation-a'), here, now: at('r1', 1), last: at('r1', 1) }), 'nothing', 'and only once until a receiver is armed or a prompt typed, as anywhere else');
});

test('Stop sends the agent back nowhere the member is present for a conversation of another agy process, or of a process it cannot tell, which it does not take over', () => {
  for (const presence of [presentFor('conversation-a', ANOTHER_PROCESS), { present: true, session: 'conversation-a' }, { present: true }]) {
    assert.equal(stopDecision({ presence, here, now: at('r1', 1), last: undefined }), 'nothing', JSON.stringify(presence));
  }
  assert.equal(stopDecision({ presence: presentFor('conversation-a'), here: { ...here, harness: undefined }, now: at('r1', 1), last: undefined }), 'nothing', 'its own process unknown');
});

test('Stop sends the agent back where the member is not present and the conversation never sent it back', () => {
  assert.equal(stopDecision({ presence: ABSENT, here, now: at(null, 1), last: undefined }), 'start');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 1), last: undefined }), 'start');
});

test('Stop sends the agent back again only once a receiver was armed or a prompt typed since it last did', () => {
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 1), last: at('r1', 1) }), 'nothing');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at(null, 1), last: at(null, 1) }), 'nothing');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r2', 1), last: at('r1', 1) }), 'start');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 1), last: at(null, 1) }), 'start');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 2), last: at('r1', 1) }), 'start');
});

test('the receiver command is the plugin\'s own receiver, as the member, for the agy harness and the conversation, by an absolute path', () => {
  assert.equal(
    receiverCommand({ pluginRoot: '/plugins/agent-board', member: 'run/critic', conversationId: '0b1c-22' }),
    'node /plugins/agent-board/board-receive.mjs --as run/critic --harness agy --session 0b1c-22',
  );
});

test('each part of the receiver command a shell would split or expand is quoted, a quote inside one included', () => {
  const command = receiverCommand({ pluginRoot: "/my plugins/it's $HOME", member: 'run/critic', conversationId: 'a;b' });
  assert.equal(command, "node '/my plugins/it'\\''s $HOME/board-receive.mjs' --as run/critic --harness agy --session 'a;b'");
});

test('the instruction names the exact command, to run in the background without waiting for it, and ends the turn', () => {
  const command = receiverCommand({ pluginRoot: '/p', member: 'run/critic', conversationId: 'c1' });
  const instruction = stopInstruction(command);
  assert.ok(instruction.includes(command), instruction);
  assert.match(instruction, /run_command/);
  assert.match(instruction, /background/);
  assert.match(instruction, /do not wait/i);
  assert.match(instruction, /end your turn/i);
});
