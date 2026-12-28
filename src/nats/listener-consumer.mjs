import { JetStreamApiError } from '@nats-io/jetstream';
import { nanos, NoRespondersError } from '@nats-io/nats-core';
import { isUnansweredInTime } from './asking-again.mjs';
import { answeredAsStored } from './stored-messages.mjs';

/** The least status of an answer that says the server failed at what it was asked, rather than that it refuses the request. */
const SERVER_FAILED = 500;

/**
 * Asks once for a consumer to be made, or to be given `config` where it is there already. Its caller
 * states it again where the server left it unanswered or failed at it, since only the caller knows how
 * long it may wait. The server fails at one stated while it still removes another of that name, which passes.
 *
 * @returns {Promise<{ stated: boolean, failure?: Error }>} whether the server says it is as stated; where it
 *   does not, the consumer may or may not be, and `failure` is the server's own, where it gave one
 * @throws what the server refused the request with, or the connection raised
 */
export async function stateConsumer(askingOnce, stream, config) {
  try {
    await askingOnce.consumers.addOrUpdate(stream, config);
    return { stated: true };
  } catch (error) {
    if (isUnansweredInTime(error)) return { stated: false };
    if (error instanceof JetStreamApiError && error.status >= SERVER_FAILED) return { stated: false, failure: error };
    throw error;
  }
}

/**
 * Asks a pull consumer for its next message once, waiting at most `wait` milliseconds. Its caller
 * asks again, since only the caller knows how long it may wait.
 *
 * @returns {Promise<{ answered: boolean, message?: Readonly<import('./stored-messages.mjs').StoredMessage> }>} the message, its
 *   `reply` the subject that acknowledges it; none where the server says so, with whatever status, or says that no consumer is
 *   there to answer; and `answered` false where it leaves the pull unanswered `requestWait` past its wait
 */
export async function pullOne(nc, stream, consumer, wait, requestWait) {
  const expires = Math.max(Math.ceil(wait), 1);
  try {
    const message = await answeredAsStored(async () => {
      const answer = await nc.request(`$JS.API.CONSUMER.MSG.NEXT.${stream}.${consumer}`, JSON.stringify({ batch: 1, expires: nanos(expires) }), { timeout: expires + requestWait });
      return answer.headers?.code > 0 ? undefined : answer;
    });
    return { answered: true, message };
  } catch (error) {
    if (isUnansweredInTime(error)) return { answered: false };
    if (error?.cause instanceof NoRespondersError) return { answered: true };
    throw error;
  }
}

/** Publishes `payload` to `subject`, as the acknowledgement of a pulled message, and resolves once the server has it. */
export async function publishedAndFlushed(nc, subject, payload) {
  nc.publish(subject, payload);
  await nc.flush();
}
