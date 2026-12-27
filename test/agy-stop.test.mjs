import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { stopDecision } from '../src/agy/stop.mjs';

const at = (armed, prompts) => ({ armed, prompts });
const THIS_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const ANOTHER_PROCESS = Object.freeze({ ...THIS_PROCESS, pid: 4343 });
const here = { conversation: 'conversation-b', harness: THIS_PROCESS };
const presentFor = (session, harness = THIS_PROCESS) => ({ present: true, session, harness });
const ABSENT = { present: false };

test("Stop sends the agent back only where its conversation needs a receiver of its own, as the shared rule decides it", () => {
  assert.equal(stopDecision({ presence: presentFor('conversation-b'), here, now: at('r2', 1), last: undefined }), 'nothing', 'present for its own conversation');
  assert.equal(stopDecision({ presence: presentFor('conversation-a', ANOTHER_PROCESS), here, now: at('r1', 1), last: undefined }), 'nothing', 'present for another process');
  assert.equal(stopDecision({ presence: presentFor('conversation-a'), here, now: at('r1', 1), last: undefined }), 'start', 'present for another conversation of its own process');
  assert.equal(stopDecision({ presence: presentFor('conversation-a'), here, now: at('r1', 1), last: at('r1', 1) }), 'nothing', 'and only once until a receiver is armed or a prompt typed, as anywhere else');
});

test('Stop sends the agent back where the member is not present and the conversation never sent it back', () => {
  assert.equal(stopDecision({ presence: ABSENT, here, now: at(null, 1), last: undefined }), 'start');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 1), last: undefined }), 'start');
});

test('Stop sends the agent back again only once a receiver was armed or the conversation prompted since it last did', () => {
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 1), last: at('r1', 1) }), 'nothing');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at(null, 1), last: at(null, 1) }), 'nothing');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r2', 1), last: at('r1', 1) }), 'start');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 1), last: at(null, 1) }), 'start');
  assert.equal(stopDecision({ presence: ABSENT, here, now: at('r1', 2), last: at('r1', 1) }), 'start');
});
