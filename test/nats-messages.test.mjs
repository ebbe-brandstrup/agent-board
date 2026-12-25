import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { grantsFrom } from '../src/grants.mjs';
import { readableMessage } from '../src/nats/messages.mjs';
import { permissionsFor } from '../src/nats/permissions.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const ID = BoardId.parse('01KCB6Y0P0000000000000000A');
const AT = '2026-12-13T10:00:00.000Z';
const GRANTS = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } });

/** A member's client whose stream holds, at each subject that starts with a key of `held`, that text. */
const clientHolding = (member, held) => ({
  member,
  permissions: permissionsFor(GRANTS, member),
  get: async (_stream, subject) => {
    const [, text] = Object.entries(held).find(([start]) => subject.startsWith(start)) ?? [];
    return text === undefined ? null : { string: () => text };
  },
});

test("a message whose delivered fact cannot be read on NATS still says which facts it holds, and refuses only that fact's time as it is read", async () => {
  const post = serialiseRecord(newPost({ id: ID, from: builder, to: critic, text: 'held', verifiedBy: 'grants-alone', at: AT, threadOf: () => undefined }));
  const read = serialiseRecord(newFact({ fact: 'read', about: ID, by: critic, at: AT }));
  const client = clientHolding(critic, { 'board.post.': post, 'board.fact.delivered.': 'junk', 'board.fact.read.': read });
  const { facts } = await (await readableMessage(client, ID)).facts();
  assert.deepEqual(['delivered' in facts, 'read' in facts, 'answered' in facts, facts.read], [true, true, false, AT]);
  assert.throws(() => facts.delivered, ({ code }) => code === 'bad-record');
});
