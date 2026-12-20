import { nanos, NoRespondersError } from '@nats-io/nats-core';
import { isUnansweredInTime } from './asking-again.mjs';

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
 * The request is not multiplexed: a pulled message arrives on its own subject rather than the
 * request's reply subject, which a multiplexed request matches its answers by, so it would wait for
 * a message it had already been sent.
 *
 * @returns {Promise<object | undefined>} the message, its `reply` the subject that acknowledges it;
 *   `undefined` where the pull ends with none: the server says so, with whatever status; it leaves
 *   the pull unanswered `requestWait` past its wait; or no consumer is there to answer it
 */
export async function pullOne(nc, stream, consumer, wait, requestWait) {
  const expires = Math.max(Math.ceil(wait), 1);
  try {
    const answer = await nc.request(`$JS.API.CONSUMER.MSG.NEXT.${stream}.${consumer}`, JSON.stringify({ batch: 1, expires: nanos(expires) }), { timeout: expires + requestWait, noMux: true });
    return answer.headers?.code > 0 ? undefined : answer;
  } catch (error) {
    if (isUnansweredInTime(error) || error?.cause instanceof NoRespondersError) return undefined;
    throw error;
  }
}

/** Publishes `payload` to `subject`, as the acknowledgement of a pulled message, and resolves once the server has it. */
export async function publishedAndFlushed(nc, subject, payload) {
  nc.publish(subject, payload);
  await nc.flush();
}
