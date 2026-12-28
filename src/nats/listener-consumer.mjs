import { nanos, NoRespondersError } from '@nats-io/nats-core';
import { isUnansweredInTime } from './asking-again.mjs';
import { answeredAsStored } from './stored-messages.mjs';

/**
 * Asks once for a consumer to be made, or to be given `config` where it is there already. Its caller
 * states it again where the server left it unanswered, since only the caller knows how long it may wait.
 *
 * @returns {Promise<boolean>} whether the server answered within the time a request waits; where it
 *   did not, the consumer may or may not be as stated
 */
export async function stateConsumer(askingOnce, stream, config) {
  try {
    await askingOnce.consumers.addOrUpdate(stream, config);
    return true;
  } catch (error) {
    if (isUnansweredInTime(error)) return false;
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
