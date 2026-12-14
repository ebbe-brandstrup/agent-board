import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { STREAM } from '../../../../src/nats/layout.mjs';
import { SUBJECTS } from '../../../../src/nats/subjects.mjs';
import { settles } from '../../values/watchdog.mjs';

/**
 * Watches, as the board account's own user, for `member`'s listen to wait on the board, for a case
 * that must change the board only once a listen waits on it rather than while it still connects.
 * A listen waits by pulling the next message from the member's listener, a request the server
 * holds until a message comes or the pull expires, so the server passing that pull on is the
 * listen waiting. Start the listen only once this has returned, since the watch sees only the pulls
 * made after it.
 *
 * @param {{ after: Function, signal: AbortSignal }} t the case, whose end closes the watching connection
 * @param {{ url: string, admin: string }} account the board account's server and its own user's credential
 * @param {string} member
 * @returns {Promise<{ waits: (listening: Promise<unknown>) => Promise<void> }>} `waits(listening)`,
 *   given the run of the member's listen, resolves at the member's first pull; it rejects at once,
 *   naming what the run ended with, where the run ends before it, and at the watchdog where neither
 *   comes
 */
export async function listenWaiting(t, { url, admin }, member) {
  const witness = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  t.after(() => witness.close());
  const pulled = firstPull(witness, member);
  await witness.flush();
  const waits = (listening) => settles(t.signal, Promise.race([pulled, endedBeforeItWaits(listening)]), 'the listen waits on the board');
  return { waits };
}

/**
 * Rejects once `listening` ends, naming what it answered. The rejection is marked handled, since a
 * listen that waited ends too, once the case has ended its wait, and nothing awaits it then.
 */
function endedBeforeItWaits(listening) {
  const ended = listening.then(endedFirst);
  ended.catch(() => {});
  return ended;
}

/** Resolves once the server passes `connection` the first pull from `member`'s listener. */
function firstPull(connection, member) {
  return new Promise((resolve) => {
    connection.subscribe(`$JS.API.CONSUMER.MSG.NEXT.${STREAM}.${SUBJECTS.listener(member)}`, { max: 1, callback: () => resolve() });
  });
}

/** @throws {Error} always, naming `ended`, what a listen that ended before it waited answered */
function endedFirst(ended) {
  throw new Error(`the listen ended before it waited on the board: ${JSON.stringify(ended)}`);
}
