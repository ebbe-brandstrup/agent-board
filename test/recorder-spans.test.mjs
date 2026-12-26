import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spansOf } from '../src/recorder/spans.mjs';

const THREAD = '00000000000000000000000001';
const REPLY = '0000000000000000000000000Z';
const row = (id, replyTo, at) => ({ kind: 'post', id, thread: THREAD, sender: 'run/builder', recipient: 'run/critic', replyTo, verifiedBy: 'grants-alone', at, text: `text of ${id}` });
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

const fact = (kind, fields = {}) => ({ id: `${THREAD}.${kind}`, message: THREAD, kind, trace: THREAD, by: 'run/critic', at: '2026-11-27T10:05:00.000Z', state: null, since: null, ...fields });
const factSpansOf = () => spansOf([fact('delivered'), fact('undeliverable', { state: 'deaf', since: '2026-11-27T10:00:00.000Z' }), { ...fact('undeliverable', { state: 'offline' }), id: `${REPLY}.undeliverable`, message: REPLY }]).resourceSpans[0].scopeSpans[0].spans;

test("a fact is a span of its own on its message's trace, a child of its message's span, at the fact's time, named for its kind", () => {
  const factSpans = factSpansOf();
  const [delivered, undeliverable] = factSpans;
  for (const span of [delivered, undeliverable]) {
    assert.equal(span.traceId, `${'0'.repeat(31)}1`);
    assert.equal(span.parentSpanId, `${'0'.repeat(15)}1`);
    assert.deepEqual([span.startTimeUnixNano, span.endTimeUnixNano], ['1795773900000000000', '1795773900000000000']);
  }
  assert.deepEqual([delivered.name, undeliverable.name], ['board delivered', 'board undeliverable']);
  assert.equal(factSpans[2].parentSpanId, `${'0'.repeat(14)}1f`);
});

test("a fact's span id is the first 64 bits of the SHA-256 of the fact's id, so the same fact always makes the same span, apart from its message's", () => {
  const factSpans = factSpansOf();
  assert.deepEqual(factSpans.slice(0, 2).map(({ spanId }) => spanId), ['2fda6ccdd3adbe44', '0a74d5c1c223ed17']);
  assert.notEqual(factSpans[2].spanId, factSpans[1].spanId);
});

test("a fact's span carries its message's id, its kind, and the fields its kind carries, those it does not know left out", () => {
  const factSpans = factSpansOf();
  const attributes = (span) => Object.fromEntries(span.attributes.map(({ key, value }) => [key, value.stringValue]));
  assert.deepEqual(attributes(factSpans[0]), { 'board.message.id': THREAD, 'board.fact.kind': 'delivered' });
  assert.deepEqual(attributes(factSpans[1]), { 'board.message.id': THREAD, 'board.fact.kind': 'undeliverable', 'board.fact.state': 'deaf', 'board.fact.since': '2026-11-27T10:00:00.000Z' });
  assert.deepEqual(attributes(factSpans[2]), { 'board.message.id': REPLY, 'board.fact.kind': 'undeliverable', 'board.fact.state': 'offline' });
});

test("A59 a returned fact's span carries its successor", () => {
  const [span] = spansOf([fact('returned', { successor: 'run/builder' })]).resourceSpans[0].scopeSpans[0].spans;
  assert.deepEqual([span.name, attribute(span, 'board.fact.successor')], ['board returned', { stringValue: 'run/builder' }]);
});

test("a filed fact's span is on the trace its message's thread gives it, and carries the thread the message moved to as a field", () => {
  const [span] = spansOf([fact('filed', { id: '01JDQ0000000000000000000F1', number: 1, thread: REPLY, project: null, effort: null })]).resourceSpans[0].scopeSpans[0].spans;
  assert.equal(span.traceId, `${'0'.repeat(31)}1`);
  assert.deepEqual(attribute(span, 'board.fact.thread'), { stringValue: REPLY });
});
