import { createHash } from 'node:crypto';
import { BoardId } from '../ids.mjs';
import { carriedFields } from '../records.mjs';
import { MESSAGE_KIND } from './rows.mjs';
import { msOfTime } from '../time-forms.mjs';

/** OpenTelemetry's kind of a span that sends a message on to another party. */
const SPAN_KIND_PRODUCER = 4;
/** OpenTelemetry's kind of a span of something that happened within the system. */
const SPAN_KIND_INTERNAL = 1;
const NANOS_PER_MILLISECOND = 1_000_000n;

/**
 * A fact as the view queues it for its span: its id, its message, kind, time and the fields its kind
 * carries, and as `trace` the thread its message was posted in.
 *
 * @typedef {import('./rows.mjs').FactRow & { trace: string }} FactSpanRow
 */

/**
 * The OTLP/HTTP JSON request that sends one span per message and one per fact: the trace is the
 * thread the message was posted in, whose 128-bit id is the trace id, and that thread is also a
 * message span's `gen_ai.conversation.id`, so a viewer groups a thread's messages as one conversation.
 * A span once sent stays on its trace, so a message moved to another thread stays on the trace it was
 * posted in, its later facts beside it, and the fact that moved it carries the thread it moved to.
 *
 * A message's span id is the last 64 bits of its message's id, the ULID's random part, and a reply's
 * parent span is the message it answers. A fact's span is a child of its message's span, named for
 * its kind, and its id is the first 64 bits of the SHA-256 of the fact's id, so
 * the same message or fact always makes the same span. A span starts and ends at its
 * message's or its fact's time. A fact's span carries its message's id, its kind, and each field its
 * kind carries (`carriedFields`) that it knows, as `board.fact.<field>`.
 *
 * @param {(import('./rows.mjs').MessageRow | FactSpanRow)[]} rows message rows and fact rows, told apart by their `kind`
 * @returns {object} the body of a POST to an OTLP/HTTP traces endpoint, as JSON
 */
export function spansOf(rows) {
  return {
    resourceSpans: [{
      resource: { attributes: [attribute('service.name', 'agent-board')] },
      scopeSpans: [{ scope: { name: 'agent-board recorder' }, spans: rows.map((row) => (row.kind === MESSAGE_KIND ? messageSpanOf(row) : factSpanOf(row))) }],
    }],
  };
}

function messageSpanOf({ id, thread, sender, recipient, replyTo, verifiedBy, at, text }) {
  return {
    traceId: BoardId.parse(thread).hex(),
    spanId: spanIdOf(id),
    ...(replyTo === null ? {} : { parentSpanId: spanIdOf(replyTo) }),
    name: 'board message',
    kind: SPAN_KIND_PRODUCER,
    ...timesOf(at),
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

function factSpanOf(row) {
  const { id, message, kind, trace, at } = row;
  const known = carriedFields(kind).filter((field) => row[field] !== null && row[field] !== undefined);
  return {
    traceId: BoardId.parse(trace).hex(),
    spanId: createHash('sha256').update(id).digest('hex').slice(0, 16),
    parentSpanId: spanIdOf(message),
    name: `board ${kind}`,
    kind: SPAN_KIND_INTERNAL,
    ...timesOf(at),
    attributes: [
      attribute('board.message.id', message),
      attribute('board.fact.kind', kind),
      ...known.map((field) => attribute(`board.fact.${field}`, row[field])),
    ],
  };
}

function timesOf(at) {
  const time = (BigInt(msOfTime(at)) * NANOS_PER_MILLISECOND).toString();
  return { startTimeUnixNano: time, endTimeUnixNano: time };
}

function spanIdOf(id) {
  return BoardId.parse(id).hex().slice(16);
}

function attribute(key, value) {
  return { key, value: { stringValue: value } };
}
