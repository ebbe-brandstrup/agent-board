import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MAX_PATH_LENGTH } from '../src/absolute-path.mjs';
import { MAX_ATTACHMENTS } from '../src/attachments.mjs';
import { ASKS, MAX_REQUEST_BYTES, requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { longestMemberId } from '../src/member-id.mjs';
import { MAX_PAYLOAD_BYTES, REQUEST_NAME_HEADER, REQUESTS, STREAM, streams } from '../src/nats/layout.mjs';
import { MAX_FIELD_KEY_LENGTH, MAX_FIELDS } from '../src/post-fields.mjs';
import { newPost, serialiseRecord } from '../src/records.mjs';
import { MAX_SHORT_LINE_LENGTH } from '../src/short-line.mjs';
import { MAX_TEXT_BYTES } from '../src/text-limit.mjs';

const id = BoardId.parse('01ARYZ6S41TSV4RRFFQ69G5FAV');
const mostIn = (name) => streams().find((stream) => stream.name === name).max_msg_size;

test("the largest request with the header that names it fits in one message of the requests' stream, which the server takes", () => {
  const header = `NATS/1.0\r\n${REQUEST_NAME_HEADER}: ${requestFileName({ message: id, fact: ASKS.acknowledge, attempt: id })}\r\n\r\n`;
  assert.ok(MAX_REQUEST_BYTES + header.length <= mostIn(REQUESTS), `${mostIn(REQUESTS)} bytes`);
  assert.ok(mostIn(REQUESTS) <= MAX_PAYLOAD_BYTES, `${mostIn(REQUESTS)} bytes`);
});

test("a post of a text at the limit, with every field and file it may carry, each character of them in the longest form JSON gives one, fits in one message of the record's stream", () => {
  const line = '\ud800'.repeat(MAX_SHORT_LINE_LENGTH);
  const reference = { source: line, id: line };
  const keys = Array.from({ length: MAX_FIELDS - 2 }, (_, index) => `k${String(index).padStart(MAX_FIELD_KEY_LENGTH - 1, '0')}`);
  const largest = serialiseRecord(newPost({
    id, from: longestMemberId(), to: longestMemberId(), text: '\u0001'.repeat(MAX_TEXT_BYTES), verifiedBy: 'recorded', recordedBy: longestMemberId(), thread: id, replyTo: id,
    fields: { ...Object.fromEntries(keys.map((key) => [key, line])), question: reference, typed: Array.from({ length: MAX_FIELDS }, () => reference) },
    stamp: { project: line, effort: line }, attachments: Array.from({ length: MAX_ATTACHMENTS }, () => `/${'\ud800'.repeat(MAX_PATH_LENGTH - 1)}`),
    filedBy: 'unfiled', at: '2026-12-08T10:00:00.000Z', threadOf: () => id,
  }));
  assert.ok(Buffer.byteLength(largest) <= Math.min(mostIn(STREAM), MAX_PAYLOAD_BYTES), `${Buffer.byteLength(largest)} bytes`);
});
