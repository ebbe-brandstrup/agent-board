import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spansOf } from '../src/recorder/spans.mjs';

const THREAD = '00000000000000000000000001';
const REPLY = '0000000000000000000000000Z';
const row = (id, replyTo, at) => ({ id, thread: THREAD, sender: 'run/builder', recipient: 'run/critic', replyTo, verifiedBy: 'grants-alone', at, text: `text of ${id}` });
const body = spansOf([row(THREAD, null, '2026-11-27T10:00:00.000Z'), row(REPLY, THREAD, '2026-11-27T10:00:01.500Z')]);
const spans = body.resourceSpans[0].scopeSpans[0].spans;
const attribute = (span, key) => span.attributes.find((one) => one.key === key)?.value;

test('one span per message, on the trace of its thread, carrying the thread as gen_ai.conversation.id', () => {
  assert.equal(spans.length, 2);
  for (const span of spans) {
    assert.equal(span.traceId, `${'0'.repeat(31)}1`);
    assert.deepEqual(attribute(span, 'gen_ai.conversation.id'), { stringValue: THREAD });
  }
});

test("a span's id is the last 64 bits of its message's id, and a reply's parent is the span of the message it answers", () => {
  assert.deepEqual(spans.map(({ spanId }) => spanId), [`${'0'.repeat(15)}1`, `${'0'.repeat(14)}1f`]);
  assert.equal(spans[0].parentSpanId, undefined);
  assert.equal(spans[1].parentSpanId, spans[0].spanId);
});

test("a span starts and ends at its message's time, in nanoseconds since the epoch as text", () => {
  assert.deepEqual([spans[1].startTimeUnixNano, spans[1].endTimeUnixNano], ['1795773601500000000', '1795773601500000000']);
});

test('a span carries the message id, sender, recipient, what verified the sender and the text, and names the service', () => {
  assert.deepEqual(attribute(spans[1], 'board.message.id'), { stringValue: REPLY });
  assert.deepEqual(attribute(spans[1], 'board.message.from'), { stringValue: 'run/builder' });
  assert.deepEqual(attribute(spans[1], 'board.message.to'), { stringValue: 'run/critic' });
  assert.deepEqual(attribute(spans[1], 'board.message.reply_to'), { stringValue: THREAD });
  assert.deepEqual(attribute(spans[1], 'board.message.verified_by'), { stringValue: 'grants-alone' });
  assert.deepEqual(attribute(spans[1], 'board.message.text'), { stringValue: `text of ${REPLY}` });
  assert.deepEqual(body.resourceSpans[0].resource.attributes, [{ key: 'service.name', value: { stringValue: 'agent-board' } }]);
});
