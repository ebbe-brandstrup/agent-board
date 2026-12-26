import { settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { ASKS, requestFileName } from '../src/forwarder/requests.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { readableMessage } from '../src/nats/messages.mjs';
import { permissionsFor, postFilters } from '../src/nats/permissions.mjs';
import { recordFor } from '../src/nats/record.mjs';
import { settlingEveryRequest } from '../src/nats/settled-requests.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { timingOf } from '../src/timing.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { answeringWhatIsPublished, apiReply, connectionFailing, notFound, storedReply } from './support/values/nats/stub-connection.mjs';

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

/** A member that may read several others, and two messages under one id, which its first filter and its last each hold. */
const READING = permissionsFor(grantsFrom({ members: { 'run/builder': {}, 'run/other': {}, 'run/critic': { address: ['run/builder'], read: ['run/builder', 'run/other'] } } }), critic);
const FILTERS = postFilters(READING);
const HELD = [{ to: critic, id: ID, from: builder }, { to: builder, id: ID, from: critic }].map((address) => ({
  subject: SUBJECTS.post(address),
  text: serialiseRecord(newPost({ ...address, text: `from ${address.from}`, verifiedBy: 'grants-alone', at: AT, threadOf: () => undefined })),
}));
const heldUnder = (filter) => HELD.find(({ subject }) => (filter.endsWith('>') ? subject.startsWith(filter.slice(0, -1)) : subject.endsWith(filter.split('*').at(-1))));

/** Answers after `turns` turns of the event loop, so what was answered in an earlier turn has been heard. */
const afterTurns = (turns, answer) => (turns === 0 ? answer() : setImmediate(() => afterTurns(turns - 1, answer)));

/** A client over a wire that answers no look for the message until every filter has been asked, and then the last asked first; any other request is answered by `other`. */
function clientAskedEveryFilter({ lookedFor, answer, other = notFound }) {
  const looks = [];
  const request = async (subject, data) => {
    const filter = lookedFor(subject, data);
    if (filter === undefined) return other(subject);
    const look = Promise.withResolvers();
    looks.push(() => look.resolve(answer(heldUnder(filter))));
    if (looks.length === FILTERS.length) for (const [at, answered] of looks.toReversed().entries()) afterTurns(at, answered);
    return look.promise;
  };
  return clientOver(settlingEveryRequest(answeringWhatIsPublished(connectionFailing({ request })), '_INBOX'), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, boundedClock()));
}

test('A64 a message is looked for under every filter at once, and the first that holds it is given', async (t) => {
  const GET = '$JS.API.DIRECT.GET.BOARD.';
  const client = await clientAskedEveryFilter({
    lookedFor: (subject) => (subject.startsWith(`${GET}board.post.`) ? subject.slice(GET.length) : undefined),
    answer: (held) => (held === undefined ? notFound() : storedReply(held.subject, held.text)),
  });
  const found = await settles(t.signal, readableMessage({ ...client, member: critic, permissions: READING }, ID), 'the message is found once every filter has been asked');
  assert.deepEqual([found.isToTheMember, found.post().text], [true, 'from run/builder']);
});

test("A64 where the record of a message's id cannot be read, the forwarder looks for the message under every filter at once, and decides on the first that holds it", async (t) => {
  const client = await clientAskedEveryFilter({
    lookedFor: (subject, data) => (subject === '$JS.API.STREAM.MSG.GET.BOARD' ? JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)).next_by_subj : undefined),
    answer: (held) => apiReply(held === undefined ? { error: { code: 404, err_code: 10037, description: 'no message found' } } : { message: { subject: held.subject, seq: 1, data: btoa(held.text), time: AT } }),
    other: (subject) => {
      const text = { [SUBJECTS.id(ID)]: 'no address', ...Object.fromEntries(HELD.map((held) => [held.subject, held.text])) }[subject.replace('$JS.API.DIRECT.GET.BOARD.', '')];
      return text === undefined ? notFound() : storedReply(subject, text);
    },
  });
  const entry = { owner: critic, name: requestFileName({ message: ID, fact: ASKS.read, attempt: ID }) };
  const record = await settles(t.signal, recordFor(client, entry, { filters: () => FILTERS, sayFault: () => {} }), 'the message is found once every filter has been asked');
  assert.equal(record.post(ID).text, 'from run/builder');
});
