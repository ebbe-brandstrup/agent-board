import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { JetStreamApiError } from '@nats-io/jetstream';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { append } from '../src/nats/record.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { systemClock } from '../src/system-clock.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const at = '2026-12-08T10:00:00.000Z';
const [parent, reply] = [BoardId.fresh(systemClock), BoardId.fresh(systemClock)];
const parentAddress = { from: critic, to: builder, id: parent };

/** The decision to record the builder's reply, which answers the critic's message. */
const replying = {
  outcome: 'recorded',
  records: [
    newPost({ id: reply, from: builder, to: critic, text: 'a reply', verifiedBy: 'credential', replyTo: parent, at, threadOf: () => parent }),
    newFact({ fact: 'delivered', about: reply, by: builder, at }),
    newFact({ fact: 'answered', about: parent, by: builder, at }),
  ],
};
const record = { addressed: (id) => (id.equals(parent) ? parentAddress : undefined) };

/** What appending the reply does on a board whose stream refuses its batch as written once, for a record it holds at each of `held`. */
async function appendedOver(held) {
  const [refusals, said] = [[], []];
  const client = {
    batch: async () => { throw new JetStreamApiError({ code: 503, err_code: 10077, description: 'maximum messages per subject exceeded' }); },
    first: async (_, subject) => (held.includes(subject) ? { subject } : null),
    writeOnce: async (subject, text) => { refusals.push([subject, JSON.parse(text).code]); },
  };
  const outcome = await append(client, record, replying, (subject) => said.push(subject));
  return { outcome, refusals, said };
}

test("a post another forwarder's commit came before, for its own id or its parent's answer, is left for a later pass, with nothing said and no refusal written", async () => {
  for (const held of [SUBJECTS.id(reply), SUBJECTS.fact('answered', parentAddress)]) {
    assert.deepEqual(await appendedOver([held]), { outcome: undefined, refusals: [], said: [] }, held);
  }
});

test('a post refused for a record the board holds of no message is refused to its sender, and said', async () => {
  const held = SUBJECTS.fact('delivered', { from: builder, to: critic, id: reply });
  assert.deepEqual(await appendedOver([held]), { outcome: 'refused', refusals: [[SUBJECTS.refused(builder, `${reply}.json`), 'bad-record']], said: [SUBJECTS.id(reply)] });
});
