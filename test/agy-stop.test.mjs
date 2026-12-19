import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { receiverCommand, stopInstruction } from '../src/agy/receiver-command.mjs';
import { stopDecision } from '../src/agy/stop.mjs';

const at = (armed, prompts) => ({ armed, prompts });

test('Stop sends the agent back nowhere the member is present', () => {
  for (const last of [undefined, at('r1', 1), at('r2', 1)]) assert.equal(stopDecision({ present: true, now: at('r2', 1), last }), 'nothing', JSON.stringify(last));
});

test('Stop sends the agent back where the member is not present and the conversation never sent it back', () => {
  assert.equal(stopDecision({ present: false, now: at(null, 1), last: undefined }), 'start');
  assert.equal(stopDecision({ present: false, now: at('r1', 1), last: undefined }), 'start');
});

test('Stop sends the agent back again only once a receiver was armed or a prompt typed since it last did', () => {
  assert.equal(stopDecision({ present: false, now: at('r1', 1), last: at('r1', 1) }), 'nothing');
  assert.equal(stopDecision({ present: false, now: at(null, 1), last: at(null, 1) }), 'nothing');
  assert.equal(stopDecision({ present: false, now: at('r2', 1), last: at('r1', 1) }), 'start');
  assert.equal(stopDecision({ present: false, now: at('r1', 1), last: at(null, 1) }), 'start');
  assert.equal(stopDecision({ present: false, now: at('r1', 2), last: at('r1', 1) }), 'start');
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
