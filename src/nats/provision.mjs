import { JetStreamApiError, jetstreamManager } from '@nats-io/jetstream';
import { Kvm } from '@nats-io/kv';
import { nameFormOfWholeBoard, refuseToProvisionAnotherForm } from './form.mjs';
import { BUCKETS, bucketOptions, streams, unreadSources } from './layout.mjs';

/** JetStream's error code for a stream to be made under a name one of another configuration holds. */
const STREAM_CONFIGURED_OTHERWISE = 10058;

/**
 * Makes what a NATS installation of the board holds (`layout.mjs`) on a connection whose user may
 * make streams, where it is not made already, and names its form last (`form.mjs`), so a board that
 * names its form is whole. Run again, it finishes a board whose provisioning was cut short, and
 * leaves a whole one as it is; several run at once end in one whole board.
 *
 * @param {object} nc a connection to the installation's account
 * @param {string} server the server, as a refusal names it
 * @throws {BoardRefusal} `bad-record`, before anything is made or changed, for a board that holds
 *   another build's records
 */
export async function provisionBoard(nc, server) {
  const jsm = await jetstreamManager(nc);
  await refuseToProvisionAnotherForm(jsm, server);
  for (const stream of streams()) await jsm.streams.add(stream);
  const kvm = new Kvm(nc);
  for (const [bucket, options] of Object.entries(bucketOptions())) await bucketMade(kvm, bucket, options);
  await jsm.streams.update(`KV_${BUCKETS.unread}`, { sources: unreadSources() });
  await nameFormOfWholeBoard(nc);
  await refuseToProvisionAnotherForm(jsm, server);
}

/**
 * Makes a bucket where it is not made already. The library looks for the bucket and then makes it,
 * so a provisioning run at the same time may make it, and give it its sources, in between; the
 * server then refuses the making, and the library, asked again, finds the bucket.
 */
async function bucketMade(kvm, bucket, options) {
  try {
    await kvm.create(bucket, options);
  } catch (error) {
    if (!(error instanceof JetStreamApiError && error.code === STREAM_CONFIGURED_OTHERWISE)) throw error;
    await kvm.create(bucket, options);
  }
}
