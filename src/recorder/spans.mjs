import { BoardId } from '../ids.mjs';
import { msOfTime } from '../time-forms.mjs';

/** OpenTelemetry's kind of a span that sends a message on to another party. */
const SPAN_KIND_PRODUCER = 4;
const NANOS_PER_MILLISECOND = 1_000_000n;

/**
 * The OTLP/HTTP JSON request that sends one span per message: the trace is the message's thread,
 * whose 128-bit id is the trace id, and the thread is also `gen_ai.conversation.id`, so a viewer
 * groups a thread's messages as one conversation. A span's id is the last 64 bits of its message's
 * id, the ULID's random part, and a reply's parent span is the message it answers, so the same
 * message always makes the same span. A span starts and ends at its message's time.
 *
 * @param {import('./rows.mjs').MessageRow[]} messages
 * @returns {object} the body of a POST to an OTLP/HTTP traces endpoint, as JSON
 */
export function spansOf(messages) {
  return {
    resourceSpans: [{
      resource: { attributes: [attribute('service.name', 'agent-board')] },
      scopeSpans: [{ scope: { name: 'agent-board recorder' }, spans: messages.map(spanOf) }],
    }],
  };
}

function spanOf({ id, thread, sender, recipient, replyTo, verifiedBy, at, text }) {
  const time = (BigInt(msOfTime(at)) * NANOS_PER_MILLISECOND).toString();
  return {
    traceId: BoardId.parse(thread).hex(),
    spanId: spanIdOf(id),
    ...(replyTo === null ? {} : { parentSpanId: spanIdOf(replyTo) }),
    name: 'board message',
    kind: SPAN_KIND_PRODUCER,
    startTimeUnixNano: time,
    endTimeUnixNano: time,
    attributes: [
      attribute('gen_ai.conversation.id', thread),
      attribute('board.message.id', id),
      attribute('board.message.from', sender),
      attribute('board.message.to', recipient),
      ...(replyTo === null ? [] : [attribute('board.message.reply_to', replyTo)]),
      attribute('board.message.verified_by', verifiedBy),
      attribute('board.message.text', text),
    ],
  };
}

function spanIdOf(id) {
  return BoardId.parse(id).hex().slice(16);
}

function attribute(key, value) {
  return { key, value: { stringValue: value } };
}
