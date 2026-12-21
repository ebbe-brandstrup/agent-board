import { headers, nuid } from '@nats-io/nats-core';
import { JetStreamApiError } from '@nats-io/jetstream';
import { askedAgain } from './asking-again.mjs';

/** JetStream's error code for a message a stream refuses to store, for any of its limits. */
const STORE_REFUSED = 10077;
/** JetStream's error code for an expectation of a subject's last message that does not hold. */
const WRONG_LAST_SEQUENCE = 10071;

/**
 * Writes messages to the stream all together or not at all: every message but the last carries the
 * batch's id and its place, and the last commits it. A batch left unanswered may have landed, so it is
 * asked again without a bound, as any write is (`askedAgain`), each time once the board is read for it,
 * until the connection closes or the run is stopped, which leaves it not known whether it landed.
 *
 * @param {object} nc
 * @param {{ subject: string, payload: string }[]} messages
 * @param {{ readLast: (subject: string) => Promise<{ string: () => string } | null>, requestWait: number, signal?: AbortSignal }} how
 *   `readLast` gives the message last stored at a subject; `requestWait` is how long the commit waits
 *   for its answer before the board is read; `signal` stops the run the write is for
 * @throws {JetStreamApiError} where the stream refuses the batch; the reason of `signal` as it aborts
 */
export async function atomicBatch(nc, messages, { readLast, requestWait, signal }) {
  const last = messages.at(-1);
  const isHeld = async () => {
    const held = await readLast(last.subject);
    return held !== null && held.string() === last.payload;
  };
  let mayHaveLanded = false;
  const writtenOnce = async () => {
    if (mayHaveLanded && await isHeld()) return;
    await batched(nc, messages, requestWait);
  };
  await askedAgain(nc, writtenOnce, { signal, unanswered: () => { mayHaveLanded = true; } });
}

/**
 * One try at `atomicBatch`, under an id of its own. The commit's answer may be lost with the batch
 * committed, so `atomicBatch` reads the last message before sending the batch again; a batch sent
 * again whole after one that landed is refused for its records written once.
 */
async function batched(nc, messages, requestWait) {
  const id = nuid.next();
  const headed = (index) => {
    const h = headers();
    h.set('Nats-Batch-Id', id);
    h.set('Nats-Batch-Sequence', String(index + 1));
    if (index === messages.length - 1) h.set('Nats-Batch-Commit', '1');
    return h;
  };
  messages.slice(0, -1).forEach(({ subject, payload }, index) => nc.publish(subject, payload, { headers: headed(index) }));
  const last = messages.at(-1);
  const answer = (await nc.request(last.subject, last.payload, { headers: headed(messages.length - 1), timeout: requestWait })).json();
  if (answer.error !== undefined) throw new JetStreamApiError(answer.error);
}

/**
 * Whether `error` is a stream's refusal of a second message on a subject that takes one. JetStream
 * gives every refusal to store a message one code, a full stream's as well, and tells them apart only
 * by the description, so a refusal for any other limit is not this one.
 *
 * @returns {boolean}
 */
export function isWrittenOnce(error) {
  const code = error?.api_error?.err_code ?? error?.code;
  const description = error?.api_error?.description ?? error?.message ?? '';
  return code === STORE_REFUSED && /per subject/i.test(description);
}

/** @returns {boolean} whether `error` is a stream's refusal of a write whose expectation of a key's last revision did not hold */
export function isWrongLastSequence(error) {
  const code = error?.api_error?.err_code ?? error?.code;
  return code === WRONG_LAST_SEQUENCE;
}
