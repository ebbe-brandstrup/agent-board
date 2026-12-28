import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { PermissionViolationError, ProtocolError, RequestError, TimeoutError } from '@nats-io/nats-core';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { permissionsFor } from '../src/nats/permissions.mjs';
import { requestsOf } from '../src/nats/request-slots.mjs';
import { newPost, serialiseRecord } from '../src/records.mjs';
import { submitPost } from '../src/forwarder/submission.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { atomicBatch } from '../src/nats/stream-writes.mjs';
import { connecting } from '../src/nats/failures.mjs';
import { REQUESTS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { REQUEST_WAIT_MS, timingOf } from '../src/timing.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { GRANTS } from './support/values/members.mjs';
import { apiReply, connectionFailing, notFound, storedReply } from './support/values/nats/stub-connection.mjs';

const builder = MemberId.parse('run/builder');

test('an atomic batch whose commit the server leaves unanswered is sent again whole, under a batch id of its own', async () => {
  const published = [];
  let commits = 0;
  const nc = {
    isClosed: () => false,
    publish: (subject, payload, { headers }) => published.push(headers.get('Nats-Batch-Id')),
    request: async (subject, payload, { headers }) => {
      commits += 1;
      published.push(headers.get('Nats-Batch-Id'));
      if (commits === 1) throw new TimeoutError();
      return { json: () => ({}) };
    },
  };
  await atomicBatch(nc, [{ subject: 'a', payload: '1' }, { subject: 'b', payload: '2' }], { readLast: async () => null, requestWait: REQUEST_WAIT_MS });
  assert.equal(published.length, 4);
  assert.deepEqual([published[0] === published[1], published[2] === published[3], published[0] === published[2]], [true, true, false]);
});

test('an atomic batch whose commit the server left unanswered, and whose last message the board holds, is not sent again', async () => {
  let sent = 0;
  const nc = {
    isClosed: () => false,
    publish: () => { sent += 1; },
    request: async () => {
      sent += 1;
      if (sent > 4) assert.fail('the batch was sent again');
      throw new TimeoutError();
    },
  };
  await atomicBatch(nc, [{ subject: 'a', payload: '1' }, { subject: 'b', payload: '2' }], { readLast: async (subject) => ({ string: () => (subject === 'b' ? '2' : 'other') }), requestWait: REQUEST_WAIT_MS });
  assert.equal(sent, 2);
});

test("a post whose write the server refuses for the member's permissions, nothing having been written, is refused not-granted with no wait, saying to issue the credential again", async () => {
  const clock = boundedClock();
  const violation = PermissionViolationError.parse(`Permissions Violation for Publish to "$JS.API.DIRECT.GET.${REQUESTS}.${SUBJECTS.request(builder, 0)}"`);
  const nc = connectionFailing({ request: async (subject) => { if (subject.startsWith('req.')) assert.fail('wrote after the server refused a request of the write'); throw violation; } });
  const client = { ...(await clientOver(await connecting('nats://stub', async () => nc), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock))), member: builder };
  const door = requestsOf({ open: async () => client }, clock, { held: async () => undefined, posted: async () => undefined });
  await assert.rejects(
    submitPost(door, { message: BoardId.fresh(systemClock) }, { to: 'run/critic', text: 'hi' }, { from: builder, timing: timingOf({ forwarder: 4000 }, clock), reachWithin: 60_000 }),
    (error) => error.code === 'not-granted' && /board issue/.test(error.message) && error.details.id === undefined,
  );
  assert.equal(clock.slept.length, 0);
});

test('a post whose connection the server closes for its credential while the write is under way, the write perhaps landed, is not answered as writing nothing: it is found out by reading, as any unknown outcome', async () => {
  const clock = boundedClock();
  let writes = 0;
  const closing = Promise.withResolvers();
  const nc = connectionFailing({
    closed: closing.promise,
    request: async (subject) => {
      if (!subject.startsWith('req.')) return notFound();
      writes += 1;
      closing.resolve(new ProtocolError('User Authentication Revoked'));
      throw new RequestError('connection closed');
    },
  });
  const client = { ...(await clientOver(await connecting('nats://stub', async () => nc), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock))), member: builder };
  const open = async () => {
    if (writes > 0) throw new BoardRefusal('not-granted', "the board's server refused the credential: Authorization Violation");
    return client;
  };
  const door = requestsOf({ open }, clock, { held: async () => undefined, posted: async () => undefined });
  const message = BoardId.fresh(systemClock);
  await assert.rejects(
    submitPost(door, { message }, { to: 'run/critic', text: 'hi' }, { from: builder, timing: timingOf({ forwarder: 4000 }, clock), reachWithin: 60_000 }),
    (error) => error.code === 'unconfirmed' && error.details.id === String(message),
  );
  assert.equal(writes, 1);
  assert.ok(clock.slept.length > 0, 'it was looked for again');
});

test('a post whose connection cannot be opened for its write, nothing having been written, is refused no-board with no id and no wait', async () => {
  const clock = boundedClock();
  let opened = 0;
  const connection = { open: async () => { opened += 1; if (opened > 1) throw new BoardRefusal('no-board', 'no board at the server'); return { whileOpen: (work) => work }; } };
  const door = requestsOf(connection, clock, { held: async () => undefined, posted: async () => undefined });
  await assert.rejects(
    submitPost(door, { message: BoardId.fresh(systemClock) }, { to: 'run/critic', text: 'hi' }, { from: builder, timing: timingOf({ forwarder: 4000 }, clock), reachWithin: 60_000 }),
    (error) => error.code === 'no-board' && error.details.id === undefined,
  );
  assert.deepEqual([opened, clock.slept.length], [2, 0]);
});

const critic = MemberId.parse('run/critic');
/** What a member asks of the board by writing a request: the member, and its ask of its port, which may be about the message `id` to the critic, one the board holds. */
const REQUESTED = {
  'a post': { caller: builder, ask: (port) => port.post({ from: builder, to: critic, text: 'hi' }) },
  'a read': { caller: critic, ask: (port, id) => port.markRead(id, critic) },
  'a request for a fact': { caller: critic, ask: (port, id) => port.recordInTheLog(critic, { about: id, request: { kind: 'finish' } }) },
};

for (const [what, { caller, ask }] of Object.entries(REQUESTED)) {
  test(`${what} whose connection closes once its request is written, and whose board is never reached again, is answered as waiting unreachable one connection lease later`, async () => {
    const CONNECTION_LEASE_MS = 7000;
    const clock = boundedClock();
    const timing = timingOf({ connection: CONNECTION_LEASE_MS }, clock);
    const id = BoardId.fresh(systemClock);
    const held = serialiseRecord(newPost({ id, from: builder, to: critic, text: 'held', verifiedBy: 'credential', at: '2026-12-08T10:00:00.000Z', threadOf: () => undefined }));
    let lostAt;
    const nc = connectionFailing({ request: async (subject) => {
      if (subject.startsWith('$JS.API.DIRECT.GET.BOARD.board.post.') && subject.includes(String(id))) return storedReply(SUBJECTS.post({ to: critic, id, from: builder }), held);
      if (!subject.startsWith('req.')) return notFound();
      lostAt = clock.now();
      return apiReply({ stream: REQUESTS, seq: 1 });
    } });
    nc.isClosed = () => lostAt !== undefined;
    const reached = { ...(await clientOver(nc, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timing)), member: caller, permissions: permissionsFor(grantsFrom(GRANTS), caller) };
    const connect = async () => {
      if (lostAt !== undefined) throw new BoardRefusal('no-board', 'no board at the server');
      return reached;
    };
    const { port } = openNatsBoard({ server: 'nats://stub' }, {}, timing, { connect });
    const answer = await ask(port, id);
    assert.deepEqual([answer.queued, answer.why, clock.now() - lostAt], ['unreachable', 'no board at the server', CONNECTION_LEASE_MS]);
  });
}
