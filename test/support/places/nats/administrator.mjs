import { jetstreamManager } from '@nats-io/jetstream';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { withCalls } from '../../../../src/nats/asking-again.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { timingOf } from '../../../../src/timing.mjs';
import { NO_CASE, settles, WATCHDOG_MS } from '../../values/watchdog.mjs';

/**
 * How the fixtures and cases reach a NATS server beside the board: each connection made here waits for
 * the server as every other wait of a test does, until it answers, closes the connection, or the
 * watchdog lapses. The client library's own limits, a second for a request and a few for JetStream's,
 * would fail a case for a server that was slow, and say nothing of what was asked.
 */

/** The limits the library and the board are given where the watchdog is to be the only one: well past it. */
const PAST_THE_WATCHDOG_MS = 10 * WATCHDOG_MS;

/** The machine's clock with a connection lease past the watchdog, for the board's own client where a fixture uses it. */
export const patientTiming = timingOf({ connection: PAST_THE_WATCHDOG_MS }, systemClock);

/**
 * Connects as the library does, with `options`, but for its limits. Each `request` made on the connection,
 * those JetStream and the key-value buckets make over it included, waits for its answer until the
 * watchdog lapses, whatever limit it is given, and then fails naming what was asked. The connection
 * is not made again once it closes, so nothing asked of it waits for a server that has gone.
 *
 * @param {{ servers: string }} options the library's
 * @returns {Promise<object>} the library's connection
 */
export async function patiently(options) {
  const connecting = connect({ ...options, timeout: PAST_THE_WATCHDOG_MS, reconnect: false });
  const nc = await settles(NO_CASE, connecting, `the server at ${options.servers} takes a connection`);
  const request = (subject, data, asked) => settles(NO_CASE, nc.request(subject, data, { ...asked, timeout: PAST_THE_WATCHDOG_MS }), `the server answers ${subject}`);
  return withCalls(nc, { request });
}

/**
 * Connects to the server at `url` as the user of `credential`, unencrypted where the server offers
 * encryption too, so it needs no authority to check the server against.
 *
 * @param {{ url: string }} server
 * @param {string} credential a credentials file's text
 * @param {object} [options] more of the library's, such as an `inboxPrefix`
 */
export const connectedAs = ({ url }, credential, options) => patiently({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(credential)), tls: null, ...options });

/** A connection as the board account's own user, who may do what no member and no forwarder does, closed once the case `t` ends. */
export async function administratorOf(t, server) {
  const nc = await connectedAs(server, server.admin);
  t.after(() => nc.close());
  return nc;
}

/** JetStream's manager as the board account's own user, its connection closed once the case `t` ends. */
export const managerOf = async (t, server) => jetstreamManager(await administratorOf(t, server));

/** Runs `work` with a connection as the board account's own user, closing it after. */
export async function asTheAccount(server, work) {
  const nc = await connectedAs(server, server.admin);
  try {
    return await work(nc);
  } finally {
    await nc.close();
  }
}
