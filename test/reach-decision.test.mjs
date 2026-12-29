import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { countsAsPrompted, reachDecision } from '../src/agy/reach-decision.mjs';

const THIS_PROCESS = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
const ANOTHER_PROCESS = Object.freeze({ ...THIS_PROCESS, pid: 4343 });
const here = { conversation: 'conversation-b', harness: THIS_PROCESS };
const presentFor = (session, harness = THIS_PROCESS) => ({ present: true, receiverAttached: true, session, harness });
const absentFor = (session) => ({ ...presentFor(session), present: false, receiverAttached: false });
const ABSENT = { present: false, receiverAttached: false };
const at = (armed, prompts, runKey) => (runKey === undefined ? { armed, prompts } : { armed, prompts, runKey });

test('A8 reachDecision on session-start returns start when absent or when presence belongs to another conversation of the same process (e.g. /new), and nothing when already present for this conversation or another process', () => {
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'session-start', now: at(null, 0, 'run-1'), last: undefined }), 'start', 'absent on new conversation');
  assert.equal(reachDecision({ presence: presentFor('conversation-a'), here, trigger: 'session-start', now: at('r1', 0, 'run-1'), last: undefined }), 'start', 'new conversation in same process (/new)');
  assert.equal(reachDecision({ presence: presentFor('conversation-b'), here, trigger: 'session-start', now: at('r2', 0, 'run-1'), last: undefined }), 'nothing', 'already present for this conversation');
  assert.equal(reachDecision({ presence: presentFor('conversation-a', ANOTHER_PROCESS), here, trigger: 'session-start', now: at('r1', 0, 'run-1'), last: undefined }), 'nothing', 'present for another process');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'session-start', now: at(null, 0, 'run-1'), last: at(null, 0, 'run-1') }), 'nothing', 'already told for this exact run');
});

test('A8 reachDecision on first-model-call returns start on resume when absent and nothing when a receiver is already present for this conversation', () => {
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'first-model-call', now: at(null, 1, 'run-2'), last: undefined }), 'start', 'resumed conversation with no receiver');
  assert.equal(reachDecision({ presence: presentFor('conversation-a'), here, trigger: 'first-model-call', now: at('r1', 1, 'run-2'), last: undefined }), 'start', 'same process, receiver serves old conversation');
  assert.equal(reachDecision({ presence: presentFor('conversation-b'), here, trigger: 'first-model-call', now: at('r2', 1, 'run-2'), last: undefined }), 'nothing', 'typed turn with receiver present never tells');
  assert.equal(reachDecision({ presence: presentFor('conversation-a', ANOTHER_PROCESS), here, trigger: 'first-model-call', now: at('r1', 1, 'run-2'), last: undefined }), 'nothing', 'present for another process');
});

test('A8 reachDecision on turn-end tells the agent where the turn left its conversation without a receiver, and once for the same run, armed receiver and prompt count', () => {
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at(null, 1, 'run-1'), last: undefined }), 'start');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at(null, 1, 'run-1'), last: at(null, 1, 'run-1') }), 'nothing');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at('r1', 1, 'run-1'), last: at('r1', 1, 'run-1') }), 'nothing');
  assert.equal(reachDecision({ presence: ABSENT, here, trigger: 'turn-end', now: at('r1', 1, 'run-1'), last: at(null, 1, 'run-1') }), 'start', 'the receiver it was told to start has armed and ended');
  assert.equal(reachDecision({ presence: presentFor('conversation-b'), here, trigger: 'turn-end', now: at('r2', 1, 'run-1'), last: undefined }), 'nothing');
});

test('A8 reachDecision returns start again when runKey changes, a new receiver was armed, or prompts increased', () => {
  for (const trigger of ['session-start', 'first-model-call', 'turn-end']) {
    assert.equal(reachDecision({ presence: ABSENT, here, trigger, now: at('r1', 1, 'run-2'), last: at('r1', 1, 'run-1') }), 'start', `${trigger}: new runKey`);
    assert.equal(reachDecision({ presence: ABSENT, here, trigger, now: at('r2', 1, 'run-1'), last: at('r1', 1, 'run-1') }), 'start', `${trigger}: new armed receiver`);
    assert.equal(reachDecision({ presence: ABSENT, here, trigger, now: at('r1', 2, 'run-1'), last: at('r1', 1, 'run-1') }), 'start', `${trigger}: higher prompt count`);
    assert.equal(reachDecision({ presence: ABSENT, here, trigger, now: at('r1', 1, 'run-1'), last: at('r1', 2, 'run-1') }), 'nothing', `${trigger}: prompts not higher`);
  }
});

test("A25 a conversation whose receiver runs is told to start none at any trigger while another of its process holds the member's record, present or not, and is told where its receiver has ended or its member is absent for it", () => {
  for (const trigger of ['session-start', 'first-model-call', 'turn-end']) {
    for (const last of [undefined, at('r1', 1, 'run-1')]) {
      const told = (presence, receiverRuns) => reachDecision({ presence, here, trigger, now: at('r2', 2, 'run-1'), last, receiverRuns });
      for (const presence of [presentFor('conversation-a'), absentFor('conversation-a')]) {
        assert.deepEqual([told(presence, true), told(presence, false)], ['nothing', 'start'], `${trigger}, ${JSON.stringify({ presence, last })}`);
      }
      assert.deepEqual([told(absentFor('conversation-b'), true), told(ABSENT, true)], ['start', 'start'], `${trigger}, ${JSON.stringify(last)}`);
    }
  }
});

test('A25 a conversation becomes the newest of its process as it starts and as its user types into it, and not by a turn that a background command\'s end began or by the end of any turn', () => {
  const becoming = (trigger) => [true, false].map((begunByAPrompt) => countsAsPrompted({ trigger, begunByAPrompt }));
  assert.deepEqual([becoming('session-start'), becoming('first-model-call'), becoming('turn-end')], [[true, true], [true, false], [false, false]]);
});

test('A8 reachDecision refuses an unknown trigger as a bad invocation', () => {
  for (const trigger of ['unknown', 'stop', '', undefined, 'toString']) {
    assert.throws(
      () => reachDecision({ presence: ABSENT, here, trigger, now: at(null, 0), last: undefined }),
      (error) => error instanceof BoardRefusal && error.code === 'bad-invocation',
      String(trigger),
    );
  }
});
