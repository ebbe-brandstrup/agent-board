import { connect, createInbox, credsAuthenticator } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { STREAM } from '../../../../src/nats/layout.mjs';
import { NO_CASE, settles } from '../../values/watchdog.mjs';

const API = '$JS.API.STREAM';

/**
 * Takes a snapshot of a NATS board's record as the installation's administrator does, by the server's own
 * API (`nats stream backup` is the same requests), and gives a function that puts it back in the record's
 * place (`nats stream restore`). Whoever calls either has the board's forwarders stopped meanwhile.
 *
 * @param {{ url: string, admin: string }} server as `newNatsBoard` gives it
 * @returns {Promise<() => Promise<void>>}
 */
export async function streamCopied(server) {
  const copy = await asTheAccount(server, snapshotOf);
  return () => asTheAccount(server, async (nc) => {
    await (await jetstreamManager(nc)).streams.delete(STREAM);
    await restored(nc, copy);
  });
}

async function asTheAccount({ url, admin }, work) {
  const nc = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  try {
    return await work(nc);
  } finally {
    await nc.close();
  }
}

/** The stream's configuration and state as the server says them, and the snapshot's parts in their order, the last one empty. */
async function snapshotOf(nc) {
  const parts = [];
  const inbox = createInbox();
  const arriving = nc.subscribe(inbox);
  const whole = (async () => {
    for await (const { data, reply } of arriving) {
      if (data.length === 0) return;
      parts.push(data);
      if (reply) nc.publish(reply);
    }
  })();
  const { config, state } = await asked(nc, `${API}.SNAPSHOT.${STREAM}`, JSON.stringify({ deliver_subject: inbox, no_consumers: true }));
  await settles(NO_CASE, whole, 'the snapshot arrives whole');
  return { config, state, parts };
}

async function restored(nc, { config, state, parts }) {
  const { deliver_subject: into } = await asked(nc, `${API}.RESTORE.${STREAM}`, JSON.stringify({ config, state }));
  for (const part of parts) await nc.request(into, part);
  await asked(nc, into, '');
}

async function asked(nc, subject, payload) {
  const answer = (await nc.request(subject, payload)).json();
  if (answer.error !== undefined) throw new Error(`${subject}: ${answer.error.description}`);
  return answer;
}
