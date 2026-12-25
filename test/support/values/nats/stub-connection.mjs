import { TimeoutError } from '@nats-io/nats-core';

/** A reply the libraries read: a JetStream API answer, as the server's JSON. */
export const apiReply = (body) => ({ data: new TextEncoder().encode(JSON.stringify(body)), headers: undefined, json: () => body, string: () => JSON.stringify(body) });
/** A reply that says the message asked for is not there, as a direct get does. */
export const notFound = () => ({ data: new Uint8Array(), headers: { code: 404, description: 'Message Not Found', get: () => undefined, has: () => false, keys: () => [] }, json: () => undefined, string: () => '' });

/** The reply that ends a batch of many with nothing in it, as a direct get gives it. */
const noResults = () => ({ data: new Uint8Array(), headers: { code: 404, description: 'No Results', get: () => undefined, has: () => false, keys: () => [] }, string: () => '' });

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
  const waited = new Map();
  const askedOf = (key) => asked.get(key) ?? 0;
  const note = (key) => {
    asked.set(key, askedOf(key) + 1);
    return askedOf(key);
  };
  const MOST_ASKS = 20;
  return {
    asked,
    waited,
    options: { inboxPrefix: '_INBOX' },
    features: { get: () => ({ min: '0', ok: true }) },
    isClosed: () => false,
    closed: () => new Promise(() => {}),
    close: async () => {},
    publish: () => {},
    request: async (subject, data, options) => {
      const { timeout: wait } = options ?? {};
      waited.set(subject, wait);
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

const encoded = (text) => new TextEncoder().encode(text);
/** A direct get's answer holding a stored message, as the server gives it. */
export const storedReply = (subject, text) => ({ data: encoded(text), headers: { code: 0, last: (name) => (name === 'Nats-Subject' ? subject : undefined), get: () => undefined, has: () => false, keys: () => [] }, string: () => text });
/** A consumer's information, as the server answers a request to make one or to ask about one. */
const consumerInfo = (name, { pending, delivered }) => ({ type: 'io.nats.jetstream.api.v1.consumer_info_response', stream_name: 'KV_unread', name, created: '2026-12-08T10:00:00Z', config: { name }, delivered: { consumer_seq: delivered, stream_seq: delivered }, ack_floor: { consumer_seq: 0, stream_seq: 0 }, num_ack_pending: 0, num_redelivered: 0, num_waiting: 0, num_pending: pending });

const KEYS_OF_UNREAD = '$KV.unread.';

const EXPECTED_LAST = 'Nats-Expected-Last-Subject-Sequence';
/**
 * The server's refusal of a write sent with an expectation of a subject's last message that does not hold;
 * undefined where it holds, or none was sent. `placeOf` gives the place of a subject's message, 0 where it has none.
 */
function expectationRefused(headers, subject, placeOf) {
  const expected = headers?.get(EXPECTED_LAST) ?? '';
  const place = placeOf(headers?.get(`${EXPECTED_LAST}-Subject`) || subject);
  return expected === '' || Number(expected) === place ? undefined : { code: 400, err_code: 10071, description: `wrong last sequence: ${place}` };
}
const SUBJECT_IS_HELD = { code: 503, err_code: 10077, description: 'maximum messages per subject exceeded' };
const NONE_FOUND = { code: 404, err_code: 10037, description: 'no message found' };

/**
 * A connection to a server whose `unread` bucket holds `entries`, each a subject and its sequence,
 * and whose board holds the records `stored` maps from their subjects, in the order they were written.
 * It answers every request at once and records each request's subject in `asked`, in order, so a case
 * counts what a NATS module asks of the server.
 *
 * - A get by subject answers the record stored there, or that there is none. A look for the bucket's
 *   first entry from a sequence answers it, whatever filter it is asked with. Any other read is answered
 *   that nothing is there.
 * - A write of a record of the board's is taken into `stored`, as its text. As the server does, it is refused
 *   where the last message it expects on a subject is another, and otherwise where its subject holds a record.
 * - A write to one of the bucket's keys, as a key's removal is, takes the key's entry out of the bucket and
 *   adds the key to `removed`, and is refused where the last entry it expects is another.
 * - A write to a key of another bucket is taken as the bucket's first, and kept nowhere. It is refused where it
 *   expects an entry to be held.
 * - Each view made is noted in `made`, by the configuration it was made with. A view made on the bucket is
 *   handed its first `handedAtOnce` entries as it is made, and the rest once it is asked about, whose
 *   answer says until then that they are pending, as a server does whose messages are still on their
 *   way to the view.
 *
 * @param {{ entries: { subject: string, seq: number, headers?: object }[], stored?: Map<string, string>, handedAtOnce?: number }} held
 */
export function connectionToUnreadBucket({ entries, stored = new Map(), handedAtOnce = entries.length }) {
  let held = entries;
  const asked = [];
  const removed = [];
  const made = [];
  const deliveries = new Map();
  const views = new Map();
  const handOver = (view, part) => {
    for (const { subject, seq, headers } of part) {
      view.delivered += 1;
      deliveries.get(view.inbox)?.({ subject, reply: `$JS.ACK.KV_unread.${view.name}.1.${seq}.${view.delivered}.1765188000000000000.0`, headers, data: encoded(''), string: () => '' });
    }
  };
  const recordWritten = (subject, data, headers) => {
    const placeOf = (one) => [...stored.keys()].indexOf(one) + 1;
    const error = expectationRefused(headers, subject, placeOf) ?? (stored.has(subject) ? SUBJECT_IS_HELD : undefined);
    if (error !== undefined) return apiReply({ error, stream: 'BOARD', seq: 0 });
    stored.set(subject, typeof data === 'string' ? data : new TextDecoder().decode(data));
    return apiReply({ stream: 'BOARD', seq: stored.size });
  };
  const keyWritten = (subject, headers) => {
    const error = expectationRefused(headers, subject, (one) => held.find((entry) => entry.subject === one)?.seq ?? 0);
    if (error !== undefined) return apiReply({ error, stream: 'KV_unread', seq: 0 });
    held = held.filter((entry) => entry.subject !== subject);
    removed.push(subject.slice(KEYS_OF_UNREAD.length));
    return apiReply({ stream: 'KV_unread', seq: entries.length + removed.length });
  };
  const keyOfAnEmptyBucketWritten = (headers, subject) => {
    const error = expectationRefused(headers, subject, () => 0);
    return apiReply(error === undefined ? { stream: 'KV', seq: 1 } : { error, stream: 'KV', seq: 0 });
  };
  const firstFound = (stream, { seq: from }) => {
    const found = stream === 'KV_unread' ? held.find(({ seq }) => seq >= from) : undefined;
    return apiReply(found === undefined ? { error: NONE_FOUND } : { message: { subject: found.subject, seq: found.seq, time: '2026-12-08T10:00:00Z' } });
  };
  const answer = (subject, data, headers) => {
    if (subject.startsWith('board.')) return recordWritten(subject, data, headers);
    if (subject.startsWith(KEYS_OF_UNREAD)) return keyWritten(subject, headers);
    if (subject.startsWith('$KV.')) return keyOfAnEmptyBucketWritten(headers, subject);
    const body = data?.length > 0 ? JSON.parse(new TextDecoder().decode(data)) : undefined;
    const [, , kind, verb, action, name] = subject.split('.');
    if (kind === 'CONSUMER' && verb === 'CREATE') {
      const view = { name: body.config.name, inbox: body.config.deliver_subject, delivered: 0, held: held.slice(handedAtOnce) };
      views.set(view.name, view);
      made.push(body.config);
      handOver(view, held.slice(0, handedAtOnce));
      return apiReply(consumerInfo(view.name, { pending: view.held.length, delivered: view.delivered }));
    }
    if (kind === 'CONSUMER' && verb === 'INFO') {
      const view = views.get(name);
      const pending = view.held.length;
      handOver(view, view.held.splice(0));
      return apiReply(consumerInfo(name, { pending, delivered: view.delivered }));
    }
    if (kind === 'CONSUMER' && verb === 'DELETE') return apiReply({ success: true });
    if (kind === 'STREAM' && verb === 'MSG' && action === 'GET') return firstFound(name, body);
    if (kind === 'DIRECT' && verb === 'GET') {
      const got = subject.split('.').slice(5).join('.');
      return stored.has(got) ? storedReply(got, stored.get(got)) : notFound();
    }
    return notFound();
  };
  return {
    asked,
    removed,
    made,
    options: { inboxPrefix: '_INBOX' },
    features: { get: () => ({ min: '0', ok: true }) },
    isClosed: () => false,
    closed: () => new Promise(() => {}),
    close: async () => {},
    publish: () => {},
    subscribe: (subject, { callback }) => {
      deliveries.set(subject, (message) => callback(null, message));
      return { unsubscribe: () => deliveries.delete(subject) };
    },
    request: async (subject, data, { headers } = {}) => {
      asked.push(subject);
      return answer(subject, data, headers);
    },
    requestMany: async (subject) => {
      asked.push(subject);
      return Object.assign((async function* none() { yield noResults(); }()), { stop: () => {} });
    },
  };
}

/**
 * A connection whose parts fail or answer as the case gives them: `request` answers each request,
 * `replies` gives the replies to a request for many, `flush` flushes, and `closed` resolves once the
 * connection has closed, with the error that closed it.
 *
 * @param {{ request?: Function, replies?: () => AsyncIterable<object>, flush?: Function, closed?: Promise<Error | undefined> }} parts
 */
export function connectionFailing({ request = async () => notFound(), replies = async function* none() { yield noResults(); }, flush = async () => {}, closed = new Promise(() => {}) }) {
  return {
    options: { inboxPrefix: '_INBOX' },
    features: { get: () => ({ min: '0', ok: true }) },
    isClosed: () => false,
    closed: () => closed,
    close: async () => {},
    publish: () => {},
    flush,
    request,
    requestMany: async () => Object.assign(replies(), { stop: () => {} }),
  };
}

/**
 * The connection `nc`, a stand-in or a live one, whose `request` answers the requests the board makes
 * over it by a subscription and a publish: what is published with that subscription's reply is asked by
 * `nc.request`, or by `nc.requestMany` where the subscription hears more than one answer, its failure
 * given to the subscription as the library gives one.
 * Everything else is the connection's own.
 */
export function answeringWhatIsPublished(nc) {
  const waiting = new Map();
  const many = new Map();
  const askedForMany = async (subject, data, inbox) => {
    try {
      for await (const answer of await nc.requestMany(subject, data, { strategy: () => true })) many.get(inbox)?.(null, answer);
    } catch (error) {
      many.get(inbox)?.(error, {});
    }
  };
  const asked = {
    subscribe: (inbox, options) => {
      if (options?.max !== 1) {
        many.set(inbox, options.callback);
        const heard = nc.subscribe?.(inbox, options);
        return { closed: new Promise(() => {}), ...heard, unsubscribe: () => { many.delete(inbox); heard?.unsubscribe(); } };
      }
      const { callback, max: _, ...how } = options;
      const closed = Promise.withResolvers();
      const stop = () => { waiting.delete(inbox); closed.resolve(); };
      const settle = (error, message) => { callback(error, message); stop(); };
      waiting.set(inbox, { settle, how });
      return { closed: closed.promise, unsubscribe: stop };
    },
    publish: (subject, data, options = {}) => {
      const one = waiting.get(options.reply);
      if (many.has(options.reply)) return askedForMany(subject, data, options.reply);
      if (one === undefined) return nc.publish(subject, data, options);
      nc.request(subject, data, { headers: options.headers, ...one.how }).then((answer) => one.settle(null, answer), (error) => one.settle(error, {}));
    },
  };
  return new Proxy(nc, {
    get: (target, name) => {
      if (Object.hasOwn(asked, name)) return asked[name];
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
