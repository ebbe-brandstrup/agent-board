import { TimeoutError } from '@nats-io/nats-core';

/** A reply the libraries read: a JetStream API answer, as the server's JSON. */
export const apiReply = (body) => ({ data: new TextEncoder().encode(JSON.stringify(body)), headers: undefined, json: () => body, string: () => JSON.stringify(body) });
/** A reply that says the message asked for is not there, as a direct get does. */
export const notFound = () => ({ data: new Uint8Array(), headers: { code: 404, description: 'Message Not Found', get: () => undefined, has: () => false, keys: () => [] }, json: () => undefined, string: () => '' });

/** The reply that ends a batch of many with nothing in it, as a direct get gives it. */
export const noResults = () => ({ data: new Uint8Array(), headers: { code: 404, description: 'No Results', get: () => undefined, has: () => false, keys: () => [] }, string: () => '' });

/**
 * A connection to a server that leaves the first ask of each request, and of each reply batch,
 * unanswered in time, and answers a later one from `answer(subject, data, options)`. It counts the
 * asks of each subject, so a case can say that the library asked again where the first was left
 * unanswered, and so went through the one door that asks again. `manyAnswer(subject)` is the list of
 * replies a request for many gives.
 *
 * @param {{ answer: Function, manyAnswer?: Function }} server
 */
export function connectionToSlowServer({ answer, manyAnswer = () => [noResults()] }) {
  const asked = new Map();
  const askedOf = (key) => asked.get(key) ?? 0;
  const note = (key) => {
    asked.set(key, askedOf(key) + 1);
    return askedOf(key);
  };
  const MOST_ASKS = 20;
  return {
    asked,
    options: { inboxPrefix: '_INBOX' },
    features: { get: () => ({ min: '0', ok: true }) },
    isClosed: () => false,
    closed: () => new Promise(() => {}),
    close: async () => {},
    publish: () => {},
    request: async (subject, data, options) => {
      const attempts = note(subject);
      if (attempts > MOST_ASKS) throw new Error(`${subject} asked again without end`);
      if (attempts === 1) throw new TimeoutError();
      return answer(subject, data, options);
    },
    requestMany: async (subject, data, { strategy }) => {
      const attempts = note(`many ${subject}`);
      if (attempts > MOST_ASKS) throw new Error(`${subject} asked again without end`);
      if (attempts === 1) throw new TimeoutError();
      const replies = manyAnswer(subject);
      const given = (async function* gives() {
        for (const reply of replies) {
          yield reply;
          if (strategy(reply) === false) return;
        }
      }());
      given.stop = () => {};
      return given;
    },
  };
}
