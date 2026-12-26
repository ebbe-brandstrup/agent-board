import { UnreadableAnswer } from './failures.mjs';
import { refuseUnreadableHeaders } from './settled-requests.mjs';

/** The headers a direct get's answer says the message's subject and its place in its stream in. */
const [STORED_ON, STORED_AT] = ['Nats-Subject', 'Nats-Sequence'];

/**
 * A stream's or a bucket's stored messages as every read of the board's gives them, and the reads that
 * ask for them by their place: the last on a subject, the last on a filter, the first on a filter from a
 * sequence, those that follow it a page at a time, and the last on each subject a filter matches. Whether a
 * message's headers can be read is judged here alone.
 *
 * @typedef {object} StoredMessage a message a stream holds, given whatever it holds: a read fails
 *   only for the server's or the connection's sake, and what cannot be read is refused where it is read
 * @property {string | undefined} subject undefined where only its headers say it and they cannot be read
 * @property {number | undefined} seq its place in the stream; undefined where only its headers say it and they cannot be read
 * @property {Date} [time] when it was stored, where the read gives it
 * @property {string} [reply] the subject that acknowledges it, where it was pulled
 * @property {number} [size] the size of its text in bytes, where the read asked for it in place of the text
 *   (`headersOnly` of `stream-views.mjs`)
 * @property {Uint8Array} data its bytes, judged by nothing, none where the read asked for its size
 * @property {object | undefined} headers refused `bad-record` where they cannot be read, or are the server's own words, as no writer of the board's leaves them
 * @property {() => string} string its text, refused as its headers are
 */

/**
 * @param {object} message as a client library gives it
 * @param {{ subject?: string, seq?: number, time?: Date, size?: number }} place what the read knows of it
 *   beside its headers; its subject is the message's own where `place` names none
 * @returns {Readonly<StoredMessage>}
 */
export function storedMessage(message, place = {}) {
  const { seq, time, size } = place;
  return Object.freeze({
    subject: 'subject' in place ? place.subject : message.subject,
    seq,
    time,
    size,
    reply: message.reply,
    data: message.data,
    get headers() {
      refuseUnreadableHeaders(message);
      return message.headers;
    },
    string() {
      refuseUnreadableHeaders(message);
      return message.string();
    },
  });
}

/** @returns {string | undefined} the value of the header `name`; undefined where the message has none, or its headers cannot be read and so say nothing */
export function headerOf(message, name) {
  return whereReadable(() => message.headers?.get(name));
}

/** @returns {string | undefined} the message's text; undefined where it cannot be read, for a read that takes such a message for none */
export function textOf(message) {
  return whereReadable(message.string);
}

function whereReadable(read) {
  try {
    return read();
  } catch (error) {
    if (error instanceof UnreadableAnswer) return undefined;
    throw error;
  }
}

/**
 * The message a request is answered with, one whose headers the request could not read among them.
 *
 * @param {() => Promise<object | undefined>} ask gives the message as the library does, or fails with `UnreadableAnswer`
 * @param {(message: object) => object} [placeOf] what the answer says of its place, asked only where its headers are read
 * @returns {Promise<Readonly<StoredMessage> | undefined>}
 */
export async function answeredAsStored(ask, { subject, placeOf = () => ({}) } = {}) {
  const at = subject === undefined ? {} : { subject };
  try {
    const message = await ask();
    return message === undefined || message === null ? undefined : storedMessage(message, { ...at, ...placeOf(message) });
  } catch (error) {
    if (error instanceof UnreadableAnswer) return storedMessage(error.answer, at);
    throw error;
  }
}

/**
 * What is held under the first of `filters` that holds any, every filter asked at once, so it takes one
 * round trip however many there are.
 *
 * @template T
 * @param {string[]} filters
 * @param {(filter: string) => Promise<T | null | undefined>} look gives what is held under one, null or undefined for nothing
 * @returns {Promise<T | undefined>} undefined where none holds any; it fails where any look does
 */
export async function heldUnderTheFirst(filters, look) {
  const held = await Promise.all(filters.map((filter) => look(filter)));
  return held.find((one) => one !== undefined && one !== null);
}

/** @returns {Promise<Readonly<StoredMessage> | null>} the last message on `subject` in `stream`; null where it holds none */
export async function lastOn(jsm, stream, subject) {
  const ask = async () => withItsHeaders(await jsm.direct.getMessage(stream, { last_by_subj: subject }));
  return (await answeredAsStored(ask, { subject, placeOf: ({ seq, time }) => ({ seq, time }) })) ?? null;
}

/**
 * The first message on `filter` in `stream` from the sequence `seq` on. It is asked of the stream's
 * leader, whose answer gives the message's place beside its headers rather than among them, so a
 * message whose headers cannot be read can still be passed over and removed.
 *
 * @returns {Promise<Readonly<StoredMessage> | null>} null where the stream holds none
 */
export async function firstFrom(jsm, stream, filter, seq) {
  return askedOfTheLeader(jsm, stream, { next_by_subj: filter, seq });
}

/**
 * @returns {Promise<Readonly<StoredMessage> | null>} the last message on `filter` in `stream`, asked of the
 *   stream's leader as `firstFrom` asks; null where it holds none
 */
export async function lastOf(jsm, stream, filter) {
  return askedOfTheLeader(jsm, stream, { last_by_subj: filter });
}

async function askedOfTheLeader(jsm, stream, query) {
  const message = await jsm.streams.getMessage(stream, query);
  return message === null ? null : storedMessage(withItsHeaders(message), { seq: message.seq });
}

/**
 * @param {object} nc a connection `settlingEveryRequest` made
 * @param {{ clock: import('../system-clock.mjs').Clock, within: number }} how as its `requestStored` takes it
 * @param {string | string[]} filter one or several
 * @returns {Promise<Readonly<StoredMessage>[]>} the last message on each subject `filter` matches in
 *   `stream`. Each arrives on the asker's inbox, and only its headers say its subject and its place,
 *   so where they cannot be read it has neither
 * @throws {import('@nats-io/jetstream').JetStreamApiError} of code 413 where they are more than one answer holds, by number or by size
 */
export async function lastMessages(nc, stream, filter, how) {
  const answers = await nc.requestStored(`$JS.API.DIRECT.GET.${stream}`, JSON.stringify({ multi_last: [filter].flat() }), { ...how, whole: true });
  return answers.map(asStoredWhereItSays);
}

/**
 * @param {{ from: number, most: number }} page the sequence it begins at, and how many messages it gives at most
 * @returns {Promise<Readonly<StoredMessage>[]>} the next messages on `filter` in `stream`, oldest first,
 *   each as `lastMessages` gives one; none where the server that answers holds none from there on
 */
export async function pageFrom(nc, stream, filter, { from, most }, how) {
  const answers = await nc.requestStored(`$JS.API.DIRECT.GET.${stream}`, JSON.stringify({ seq: from, next_by_subj: filter, batch: most }), how);
  return answers.map(asStoredWhereItSays);
}

/** A message answered by a direct get, at the subject and place its headers say. */
function asStoredWhereItSays(answer) {
  const said = (name) => headerOf(storedMessage(answer), name);
  const seq = said(STORED_AT);
  return storedMessage(answer, { subject: said(STORED_ON), seq: seq === undefined ? undefined : Number(seq) });
}

/** A message the library gives by its place, whose headers it names `header`, as one it delivers, whose headers it names `headers`. */
function withItsHeaders(message) {
  if (message === null) return null;
  return {
    subject: message.subject,
    seq: message.seq,
    time: message.time,
    data: message.data,
    get headers() {
      return message.header;
    },
    string: () => message.string(),
  };
}
