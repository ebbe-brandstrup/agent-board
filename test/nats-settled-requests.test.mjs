import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { NoRespondersError, PermissionViolationError, RequestError, TimeoutError } from '@nats-io/nats-core';
import { JetStreamApiError } from '@nats-io/jetstream';
import { isOfTheBoard, UnreadableAnswer } from '../src/nats/failures.mjs';
import { isMoreThanOneAnswer, settlingEveryRequest } from '../src/nats/settled-requests.mjs';
import { boundedClock, otherWorkFirst } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { answeringWhatIsPublished } from './support/values/nats/stub-connection.mjs';

const encoded = (text) => new TextEncoder().encode(text);
const headersWith = (code, names = []) => ({ code, has: (name) => names.includes(name) });
/** A connection whose server answers a request as `answer` does, throwing what the library gives a subscription as its failure. */
const requestingOf = (answer) => settlingEveryRequest(answeringWhatIsPublished({ request: async (...asked) => answer(...asked) }), '_INBOX');
const failureOf = (answer) => requestingOf(answer).request('a.subject', '', { timeout: 50 }).then(() => assert.fail('answered'), (error) => error);

test("a request is answered with the message that came, the server's own status among them, which its asker reads", async () => {
  for (const answer of [{ data: encoded('here'), headers: undefined }, { data: encoded('here'), headers: headersWith(0, ['Nats-Sequence']) }, { data: encoded(''), headers: headersWith(404) }]) {
    assert.equal(await requestingOf(() => answer).request('a.subject', ''), answer);
  }
});

test('a message of a stream whose headers cannot be read, or begin with a status, fails the one request as unreadable, with the message, and is no failure of the board', async () => {
  const unreadable = { data: encoded(''), get headers() { throw new Error('no name is read'); } };
  const stored = { data: encoded(''), headers: headersWith(503, ['Nats-Sequence']) };
  const pulled = { data: encoded(''), reply: '$JS.ACK.BOARD.listener.1.1.1.1.0', headers: headersWith(404) };
  for (const answer of [unreadable, stored, pulled]) {
    const failure = await failureOf(() => answer);
    assert.deepEqual([failure instanceof UnreadableAnswer, failure.code, failure.answer === answer, isOfTheBoard(failure)], [true, 'bad-record', true, false]);
  }
});

test("a request fails as the library's does: unanswered in time, not permitted, or with nobody there to answer it", async () => {
  assert.ok(await failureOf(() => { throw new TimeoutError(); }) instanceof TimeoutError);
  const denied = await failureOf(() => { throw new PermissionViolationError('denied', 'publish', 'a.subject'); });
  assert.deepEqual([denied instanceof RequestError, denied.cause instanceof PermissionViolationError], [true, true]);
  const nobody = await failureOf(() => ({ data: encoded(''), headers: headersWith(503) }));
  assert.deepEqual([nobody instanceof RequestError, nobody.cause instanceof NoRespondersError], [true, true]);
});

test('a request whose connection closes before its answer fails rather than waiting', async () => {
  const nc = { subscribe: () => ({ closed: Promise.resolve(), unsubscribe: () => {} }), publish: () => {} };
  await assert.rejects(settlingEveryRequest(nc, '_INBOX').request('a.subject', ''), (error) => error instanceof RequestError && /connection closed/.test(error.message));
});

test('a request the library will not send fails with what it throws, and the closing of its subscription is left for no one to hear', async () => {
  const unheard = [];
  const heard = (reason) => unheard.push(reason);
  process.on('unhandledRejection', heard);
  try {
    const closed = Promise.withResolvers();
    const tooLarge = new Error('payload too large');
    const nc = { subscribe: () => ({ closed: closed.promise, unsubscribe: closed.resolve }), publish: () => { throw tooLarge; } };
    await assert.rejects(settlingEveryRequest(nc, '_INBOX').request('a.subject', ''), (error) => error === tooLarge);
    await otherWorkFirst();
    assert.deepEqual(unheard, []);
  } finally {
    process.off('unhandledRejection', heard);
  }
});

describe('a request for every stored message of a filter', () => {
  const ended = (code, description) => ({ data: encoded(''), headers: { ...headersWith(code), description } });
  const stored = { data: encoded('here'), headers: headersWith(0, ['Nats-Sequence']) };
  const unreadable = { data: encoded('here'), get headers() { throw new Error('no name is read'); } };
  const answersOf = (answers, clock = systemClock, within = 1000, subscription = {}, whole = undefined) => {
    const nc = { requestMany: async () => answers, subscribe: () => ({ unsubscribe: () => { subscription.ended = true; } }) };
    return settlingEveryRequest(answeringWhatIsPublished(nc), '_INBOX').requestStored('a.subject', '', { clock, within, whole });
  };

  test('is answered with each message that came, one whose headers cannot be read among them, up to the word that there are no more', async () => {
    assert.deepEqual(await answersOf([stored, unreadable, ended(204, 'EOB'), stored]), [stored, unreadable]);
    assert.deepEqual(await answersOf([ended(404, 'No Results')]), []);
  });

  test("fails with any other word of the server's, where nobody is there to answer it, and where the end does not come in time, ending what it listened on", async () => {
    await assert.rejects(answersOf([stored, ended(408, 'Bad Request')]), (error) => error instanceof JetStreamApiError && error.message === 'Bad Request');
    await assert.rejects(answersOf([ended(503, '')]), (error) => error instanceof RequestError && error.cause instanceof NoRespondersError);
    const subscription = {};
    await assert.rejects(answersOf([stored], boundedClock(), 1000, subscription), TimeoutError);
    assert.equal(subscription.ended, true, 'the subscription the answers came on is ended');
  });

  test('asked for whole, fails as more than one answer holds where the server refuses so many or ends early for their size, and asked for as a page is given as far as it goes', async () => {
    const leaving = (leftOut) => ({ data: encoded(''), headers: { ...headersWith(204), description: 'EOB', get: () => leftOut } });
    const whole = (answers) => answersOf(answers, systemClock, 1000, {}, true);
    for (const last of [{ data: encoded(''), headers: { ...ended(413, 'Too Many Results').headers, get: () => '' } }, leaving('3')]) await assert.rejects(whole([stored, last]), isMoreThanOneAnswer);
    assert.deepEqual([await whole([stored, leaving('0')]), await answersOf([stored, leaving('3')])], [[stored], [stored]]);
    assert.equal(isMoreThanOneAnswer(await whole([{ data: encoded(''), headers: { ...ended(408, 'Bad Request').headers, get: () => '' } }]).catch((error) => error)), false);
  });
});
