import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { RECORDED_HOME, recordingOf } from './support/values/harness-events.mjs';

const HOOK_RECORDINGS = ['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop'];

test('A1: agy hook recordings hold the keys the door reads', () => {
  for (const name of HOOK_RECORDINGS) {
    const recording = recordingOf('agy', name);
    assert.equal(typeof recording.recorded, 'string', name);
    assert.ok(recording.recorded.length > 0, name);
    const { event } = recording;
    assert.equal(event.hookEventName, name, name);
    assert.equal(typeof event.conversationId, 'string', name);
    assert.ok(event.conversationId.length > 0, name);
    assert.equal(event.rootConversationId, event.conversationId, name);
    assert.equal(typeof event.artifactDirectoryPath, 'string', name);
    assert.ok(event.artifactDirectoryPath.startsWith(RECORDED_HOME), name);
    assert.equal(typeof event.transcriptPath, 'string', name);
    assert.ok(event.transcriptPath.startsWith(RECORDED_HOME), name);
  }
  for (const name of ['PreInvocation', 'PostInvocation']) {
    const { event } = recordingOf('agy', name);
    assert.equal(typeof event.initialNumSteps, 'number', name);
    assert.equal(typeof event.invocationNum, 'number', name);
  }
  const stop = recordingOf('agy', 'Stop').event;
  assert.equal(typeof stop.continuationActive, 'boolean');
  assert.equal(typeof stop.fullyIdle, 'boolean');
});

test('A1: agy CommandEnv recording holds ANTIGRAVITY_SOURCE_METADATA whose conversationId matches SessionStart', () => {
  const recording = recordingOf('agy', 'CommandEnv');
  assert.equal(typeof recording.recorded, 'string');
  assert.ok(recording.recorded.length > 0);
  const { event } = recording;
  assert.equal(typeof event.BOARD_MEMBER, 'string');
  assert.ok(event.BOARD_MEMBER.length > 0);
  assert.equal(typeof event.BOARD_KEEPER, 'string');
  assert.ok(event.BOARD_KEEPER.length > 0);
  assert.equal(typeof event.ANTIGRAVITY_SOURCE_METADATA, 'string');
  const metadata = JSON.parse(event.ANTIGRAVITY_SOURCE_METADATA);
  const sessionStart = recordingOf('agy', 'SessionStart').event;
  assert.equal(metadata.conversationId, sessionStart.conversationId);
  assert.equal(metadata.rootConversationId, sessionStart.rootConversationId);
  assert.equal(metadata.tool.conversationId, sessionStart.conversationId);
});
