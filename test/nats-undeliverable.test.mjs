import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { appendUndeliverable, natsUndeliverableStore } from '../src/nats/undeliverable.mjs';
import { newFact } from '../src/records.mjs';
import { askCounter } from './support/values/nats/ask-counter.mjs';

const [sender, recipient] = [MemberId.parse('run/builder'), MemberId.parse('run/critic')];

const MESSAGES = 30;

test("following the board's unread entries reports progress after each entry read, however many there are", async () => {
  const { counted, asked, progressed } = askCounter();
  const client = { first: async (stream, filter, seq) => asked(seq > MESSAGES ? null : { seq, subject: `$KV.unread.names-no-message-${seq}` }) };
  const store = natsUndeliverableStore(client, () => {});
  const { messages, cursor } = await store.postedSince(undefined, progressed);
  assert.deepEqual([messages, cursor, counted.reports, counted.most], [[], MESSAGES + 1, MESSAGES, 1]);
});

test('appending undeliverable facts reports progress after each fact written or passed over, however many there are', async () => {
  const { counted, asked, progressed } = askCounter();
  const decided = Array.from({ length: MESSAGES }, (_, index) => {
    const id = BoardId.parse(`01JF${String(index).padStart(22, '0')}`);
    return { fact: newFact({ fact: 'undeliverable', about: id, by: recipient, at: '2026-12-08T10:00:00.000Z', state: 'offline' }), address: { to: recipient, id, from: sender } };
  });
  const client = { writeOnce: async () => asked({ seq: 1 }) };
  assert.equal(await appendUndeliverable(client, decided, progressed), MESSAGES);
  assert.deepEqual([counted.reports, counted.most], [MESSAGES, 1]);
});
