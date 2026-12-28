import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { AuthorizationError, ClosedConnectionError, ConnectionError, InvalidArgumentError, NoRespondersError, PermissionViolationError, ProtocolError, RequestError, TimeoutError, UserAuthenticationExpiredError } from '@nats-io/nats-core';
import { submitPost } from '../src/forwarder/submission.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { take } from '../src/nats/adapter.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { connectWith } from '../src/nats/connect.mjs';
import { settlingEveryRequest } from '../src/nats/settled-requests.mjs';
import { asSystem } from '../src/nats/installation.mjs';
import { clockWhileOpen, closingOf, connecting, whileOpenOn } from '../src/nats/failures.mjs';
import { SLOTS } from '../src/nats/layout.mjs';
import { requestsOf } from '../src/nats/request-slots.mjs';
import { newPost, serialiseRecord } from '../src/records.mjs';
import { BoardRefusal, isOfOneMessage } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { answeringWhatIsPublished, apiReply, connectionFailing, notFound } from './support/values/nats/stub-connection.mjs';

const SERVER = 'nats://board.example:4222';
const builder = MemberId.parse('run/builder');
const critic = MemberId.parse('run/critic');

/** A kind of error neither the client library nor Node raises, as a later version of either might. */
class ErrorOfAKindNobodyListed extends Error {}

const socketError = (code) => Object.assign(new Error(`read ${code}`), { code, errno: -1, syscall: 'read' });

/** The board refusal an attempt ends in, failing where it ends any other way. */
const refusalOf = (attempt) => attempt.then(
  () => assert.fail('it did not fail'),
  (error) => (error instanceof BoardRefusal ? error : assert.fail(`not a board refusal: ${error?.stack ?? error}`)),
);

/** Connecting through a transport that fails with `error`. */
const connectingFailedBy = (error) => connectWith({ server: SERVER }, 'a credential', timingOf(undefined, systemClock), { transport: async () => { throw error; } });

/** The client over a connection to a server, as the board makes it. */
const clientOn = async (nc, timing = timingOf(undefined, systemClock), answering = answeringWhatIsPublished) => clientOver(await connecting(SERVER, async () => settlingEveryRequest(answering(nc), '_INBOX')), { server: SERVER, inboxPrefix: '_INBOX' }, timing);

/** A get over a connection whose request fails with `error`; the connection closes with `closedBy`, where one is given. */
const askingFailedBy = async (error, closedBy) => {
  const client = await clientOn(connectionFailing({ request: async () => { throw error; }, closed: closedBy }));
  return client.whileOpen(client.get('BOARD', 'board.post.x'));
};

/** A connection's closing, given once the work already begun has run, as the client library gives it after it has failed the requests under way. */
const closingLater = (error) => new Promise((resolve) => { setImmediate(() => resolve(error)); });

const CONNECTION_FAILURES = [
  ['a reset socket', socketError('ECONNRESET')],
  ['a broken pipe', socketError('EPIPE')],
  ['an unreachable network', socketError('ENETUNREACH')],
  ['a refused connection', new ConnectionError('connection refused', { cause: socketError('ECONNREFUSED') })],
  ['a server that closed the socket with no error', new ConnectionError('error connecting - node provided an undefined error')],
  ['a connection already closed', new ClosedConnectionError()],
  ['an unanswered connect', new TimeoutError()],
  ["the server's own limit on connections", new ProtocolError('maximum connections exceeded')],
  ['an authentication the server gave up waiting for', new AuthorizationError('Authentication Timeout')],
  ['a kind of error nobody listed', new ErrorOfAKindNobodyListed('the dog ate it')],
];

describe('a failure of the connection to the NATS board', () => {
  for (const [what, error] of CONNECTION_FAILURES) {
    test(`${what}, met while connecting, is refused no-board, naming the server and what failed`, async () => {
      const refusal = await refusalOf(connectingFailedBy(error));
      assert.deepEqual([refusal.code, refusal.message.includes(SERVER), refusal.message.includes(error.message)], ['no-board', true, true], refusal.message);
    });
  }

  test('the system account cannot be reached either, so its work is refused no-board', async () => {
    const refusal = await refusalOf(asSystem({ server: SERVER }, 'a credential', async () => assert.fail('it was reached'), timingOf(undefined, systemClock), { transport: async () => { throw socketError('ECONNREFUSED'); } }));
    assert.deepEqual([refusal.code, refusal.message.includes(SERVER), refusal.message.includes('ECONNREFUSED')], ['no-board', true, true], refusal.message);
  });

  test('a text that is no credential, given for the system account, is refused bad-credential once the server asks for one', async () => {
    const asked = async ({ authenticator }) => authenticator('a nonce');
    const refusal = await refusalOf(asSystem({ server: SERVER }, 'not a credentials file', async () => assert.fail('it was reached'), timingOf(undefined, systemClock), { transport: asked }));
    assert.equal(refusal.code, 'bad-credential', refusal.message);
  });

  for (const [what, error] of [
    ['a connection lost under a flush', new RequestError('connection disconnected')],
    ['a reset socket', socketError('ECONNRESET')],
    ['nothing on the server to take the request', new RequestError("no responders: 'x'", { cause: new NoRespondersError('x') })],
    ['a kind of error nobody listed', new ErrorOfAKindNobodyListed('the dog ate it')],
  ]) {
    test(`${what}, met by a request, is refused no-board`, async () => {
      assert.equal((await refusalOf(askingFailedBy(error))).code, 'no-board');
    });
  }

  test('a failure met part way through the replies to a request for many is refused no-board', async () => {
    const client = await clientOn(connectionFailing({ replies: async function* replies() { throw new ErrorOfAKindNobodyListed('cut off'); } }));
    assert.equal((await refusalOf(client.whileOpen(client.lastMessages('KV_forwarders', '$KV.forwarders.*')))).code, 'no-board');
  });

  test('an acknowledgement whose connection closes before the server has it is refused no-board rather than waited for without end', async () => {
    let closes;
    const post = newPost({ id: BoardId.fresh(systemClock), from: builder, to: critic, text: 'hello', verifiedBy: 'credential', at: '2026-12-08T10:00:00.000Z', threadOf: () => undefined });
    const nc = connectionFailing({
      closed: new Promise((resolve) => { closes = resolve; }),
      flush: () => { closes(socketError('ECONNRESET')); return new Promise(() => {}); },
      request: async (subject) => (subject.includes('MSG.NEXT') ? { subject: SUBJECTS.post(post), reply: '$JS.ACK.x', string: () => serialiseRecord(post) } : apiReply({ name: 'c', config: {} })),
    });
    const taken = await take({ ...(await clientOn(nc)), member: critic }, critic, {}, timingOf(undefined, systemClock));
    assert.equal((await refusalOf(taken.ack())).code, 'no-board');
  });

  test('an acknowledgement sent once the connection has closed is refused no-board, though the client library throws as it is published', async () => {
    const nc = connectionFailing({ closed: closingLater(undefined) });
    nc.publish = () => { throw new ClosedConnectionError(); };
    const client = await clientOn(nc);
    assert.equal((await refusalOf(client.acknowledge('$JS.ACK.x'))).code, 'no-board');
  });
});

describe('why a connection closed', () => {
  const CLOSINGS = [
    ['a reset socket', socketError('ECONNRESET'), 'no-board', 'ECONNRESET'],
    ['an authentication that ran out of time', new AuthorizationError('Authentication Timeout'), 'no-board', 'Authentication Timeout'],
    ['a fault of the kind a wrong call raises', new TypeError('what the server said cannot be read'), 'no-board', 'cannot be read'],
    ['a revoked credential', new ProtocolError('User Authentication Revoked'), 'not-granted', 'User Authentication Revoked'],
    ['an expired credential', new UserAuthenticationExpiredError('User Authentication Expired'), 'not-granted', 'User Authentication Expired'],
    ['an expired account', new AuthorizationError('Account Authentication Expired'), 'not-granted', 'Account Authentication Expired'],
  ];
  for (const [what, error, code, said] of CLOSINGS) {
    test(`${what} is what a wait the closing ended is refused for, ${code}`, async () => {
      const client = await clientOn(connectionFailing({ closed: Promise.resolve(error) }));
      const refusal = await refusalOf(client.whileOpen(new Promise(() => {})));
      assert.deepEqual([refusal.code, refusal.message.includes(said)], [code, true], refusal.message);
    });

    test(`${what} is what a request the closing cut off is refused for, ${code}, though the request fails first saying only that the connection closed`, async () => {
      const refusal = await refusalOf(askingFailedBy(new RequestError('connection closed'), closingLater(error)));
      assert.deepEqual([refusal.code, refusal.message.includes(said)], [code, true], refusal.message);
    });
  }

  test('is not what the board\'s own decision or a fault is taken for, made as the connection closes', async () => {
    const client = await clientOn({ ...connectionFailing({ closed: closingLater(undefined) }), isClosed: () => true });
    for (const own of [new BoardRefusal('unknown-message', 'there is no such message'), new TypeError('not a function')]) {
      await assert.rejects(client.whileOpen((async () => { throw own; })()), (error) => error === own);
    }
  });

  test("is what a request for many is refused for where the client library gives up on its replies itself", async () => {
    let closed = false;
    const closing = Promise.withResolvers();
    const nc = { ...connectionFailing({ closed: closing.promise, replies: async function* stalled() { await new Promise(() => {}); } }), isClosed: () => closed };
    const client = await clientOn(nc);
    const refusal = refusalOf(client.whileOpen((async () => {
      closed = true;
      setImmediate(() => closing.resolve(new ProtocolError('User Authentication Revoked')));
      throw new TimeoutError();
    })()));
    assert.equal((await refusal).code, 'not-granted');
  });
});

/** A promise that never settles, with how many reactions it, and each promise made of it, has been given: a promise lets go of none until it settles. */
function unsettledCountingItsReactions() {
  let reactions = 0;
  class Counted extends Promise {
    then(...given) {
      reactions += 1;
      return super.then(...given);
    }
  }
  return { promise: new Counted(() => {}), reactions: () => reactions };
}

/** How much is registered on `signal`: its listeners, and the signals `AbortSignal.any` made of it, which Node keeps under a symbol of its own. */
function registeredOn(signal) {
  const dependants = Object.getOwnPropertySymbols(signal).find(({ description }) => description === 'kDependantSignals');
  return getEventListeners(signal, 'abort').length + (signal[dependants]?.size ?? 0);
}

describe('work that has settled while its connection stays open', () => {
  const CALLS = 50;
  const settledWork = async (whileOpen) => {
    for (let call = 0; call < CALLS; call += 1) {
      await whileOpen(Promise.resolve('done'));
      await assert.rejects(whileOpen(Promise.reject(new BoardRefusal('unknown-message', 'there is no such message'))), BoardRefusal);
    }
  };

  test('leaves no reaction on the promise of its closing', async () => {
    const closing = unsettledCountingItsReactions();
    const client = await clientOn(connectionFailing({ closed: closing.promise }));
    const beforeAny = closing.reactions();
    await settledWork(client.whileOpen);
    for (let call = 0; call < CALLS; call += 1) await client.clock.sleep(0);
    assert.equal(closing.reactions(), beforeAny);
  });

  test('leaves nothing on the signal of its closing, where work still under way is registered', async () => {
    const nc = connectionFailing({});
    const closing = closingOf(nc, SERVER);
    const whileOpen = whileOpenOn(nc, closing, SERVER);
    const clock = clockWhileOpen(closing, systemClock);
    await settledWork(whileOpen);
    for (let call = 0; call < CALLS; call += 1) await clock.sleep(0, { signal: new AbortController().signal });
    assert.equal(registeredOn(closing), 0);
    whileOpen(new Promise(() => {}));
    assert.equal(registeredOn(closing), 1);
  });

  test("leaves nothing on the signal a wait was given, whether the wait ended or was ended by it", async () => {
    const { clock } = await clientOn(connectionFailing({}));
    const stopping = new AbortController();
    for (let call = 0; call < CALLS; call += 1) await clock.sleep(0, { signal: stopping.signal });
    assert.equal(registeredOn(stopping.signal), 0);
    const cutShort = assert.rejects(clock.sleep(3_600_000, { signal: stopping.signal }), { name: 'AbortError', cause: 'asked to stop' });
    stopping.abort('asked to stop');
    await cutShort;
    assert.equal(registeredOn(stopping.signal), 0);
  });

  test('is counted by what Node keeps of a signal another was made of', () => {
    const source = new AbortController();
    const made = AbortSignal.any([source.signal, new AbortController().signal]);
    assert.deepEqual([registeredOn(source.signal), made.aborted], [1, false]);
  });
});

describe('what the NATS server judged and refused', () => {
  for (const error of [
    new AuthorizationError('Authorization Violation'),
    new AuthorizationError('Account Authentication Expired'),
    new UserAuthenticationExpiredError('User Authentication Expired'),
    new ProtocolError('User Authentication Revoked'),
  ]) {
    test(`a credential refused as "${error.message}" is refused not-granted, of the credential and not of one message`, async () => {
      const refusal = await refusalOf(connectingFailedBy(error));
      assert.deepEqual([refusal.code, refusal.message.includes(error.message), isOfOneMessage(refusal)], ['not-granted', true, false]);
    });
  }

  test("a request refused for the credential's permissions is refused not-granted, saying to issue the credential again", async () => {
    const violation = PermissionViolationError.parse('Permissions Violation for Publish to "$JS.API.DIRECT.GET.BOARD.board.post.x"');
    const refusal = await refusalOf(askingFailedBy(new RequestError(violation.message, { cause: violation })));
    assert.deepEqual([refusal.code, /board issue/.test(refusal.message)], ['not-granted', true]);
  });

  test("a request the server answers with an error is refused board-failed, in the server's words, not as a connection lost", async () => {
    const client = await clientOn(connectionFailing({ request: async () => apiReply({ error: { code: 503, err_code: 10047, description: 'insufficient storage resources, the stream is closed' } }) }));
    for (const ask of [() => client.jsm.consumers.info('S', 'c'), () => client.batch([{ subject: 'board.post.a', payload: '1' }])]) {
      const refusal = await refusalOf(client.whileOpen(ask()));
      assert.deepEqual([refusal.code, refusal.message], ['board-failed', 'insufficient storage resources, the stream is closed']);
    }
  });
});

describe('a fault that is not the board\'s', () => {
  test('an error raised by the code around a request is thrown as it is, whatever its words', async () => {
    for (const fault of [new TypeError('not a function'), new Error('the deadline timeout is closed'), new Error('authentication is undefined')]) {
      const client = await clientOn(connectionFailing({}));
      await assert.rejects(client.whileOpen((async () => { throw fault; })()), (error) => error === fault, fault.message);
    }
  });

  test('a call the client library refuses as made wrongly is thrown as it is, while connecting and by a request', async () => {
    for (const fault of [new TypeError('servers must be a string: connection closed'), InvalidArgumentError.format('timeout', 'must be greater than 0')]) {
      await assert.rejects(connectingFailedBy(fault), (error) => error === fault);
      const client = await clientOn({ ...connectionFailing({}), subscribe: () => ({ closed: new Promise(() => {}), unsubscribe: () => {} }), publish: () => { throw fault; } }, undefined, (nc) => nc);
      await assert.rejects(client.whileOpen(client.get('BOARD', 'board.post.x')), (error) => error === fault);
    }
  });

  test('a credential that cannot be read is refused bad-credential, not as a server out of reach', async () => {
    const connecting = connectWith({ server: SERVER }, 'not a credentials file', timingOf(undefined, systemClock), { transport: async ({ authenticator }) => authenticator('nonce') });
    assert.equal((await refusalOf(connecting)).code, 'bad-credential');
  });
});

describe('a post whose write the server answers with a refusal', () => {
  const refusing = () => apiReply({ error: { code: 400, err_code: 10077, description: 'maximum bytes exceeded' } });
  const takenSlot = () => apiReply({ error: { code: 400, err_code: 10077, description: 'maximum messages per subject exceeded' } });

  /** A post over a connection whose writes of a request are answered by `write`, with the waits it made. */
  async function postedOver(write) {
    const clock = boundedClock();
    const timing = timingOf({ forwarder: 4000 }, clock);
    const client = { ...(await clientOn(connectionFailing({ request: async (subject) => (subject.startsWith('req.') ? write() : notFound()) }), timing)), member: builder };
    const door = requestsOf({ open: async () => client }, clock, { held: async () => undefined, posted: async () => undefined });
    const message = BoardId.fresh(systemClock);
    const refusal = await refusalOf(submitPost(door, { message }, { to: 'run/critic', text: 'hi' }, { from: builder, timing, reachWithin: 1000 }));
    return { refusal, id: message.toString(), waits: clock.slept.length };
  }

  test("is refused board-failed in the server's words with no wait, since nothing was written", async () => {
    const { refusal, waits } = await postedOver(refusing);
    assert.deepEqual([refusal.code, refusal.message, waits], ['board-failed', 'maximum bytes exceeded', 0]);
  });

  test('is unconfirmed, with its id, where an earlier ask of the write went unanswered and may have landed', async () => {
    let asks = 0;
    const { refusal, id } = await postedOver(() => { asks += 1; if (asks === 1) throw new TimeoutError(); return refusing(); });
    assert.deepEqual([refusal.code, refusal.details.id], ['unconfirmed', id]);
  });

  test("is unconfirmed, with its id, where an earlier ask of the write went unanswered and a later one is refused for the credential's permissions", async () => {
    let asks = 0;
    const violation = PermissionViolationError.parse('Permissions Violation for Publish to "req.x"');
    const { refusal, id } = await postedOver(() => { asks += 1; throw asks === 1 ? new TimeoutError() : new RequestError(violation.message, { cause: violation }); });
    assert.deepEqual([refusal.code, refusal.details.id], ['unconfirmed', id]);
  });

  test('is unconfirmed, with its id, where every slot is taken and an unanswered ask of the write may have taken one', async () => {
    let asks = 0;
    const { refusal, id } = await postedOver(() => { asks += 1; if (asks === 1) throw new TimeoutError(); return takenSlot(); });
    assert.ok(asks > SLOTS);
    assert.deepEqual([refusal.code, refusal.details.id], ['unconfirmed', id]);
  });
});
