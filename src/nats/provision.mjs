import { jetstreamManager } from '@nats-io/jetstream';
import { Kvm } from '@nats-io/kv';
import { BUCKETS, bucketOptions, streams, unreadSources } from './layout.mjs';

/**
 * Makes what a NATS installation of the board holds (`layout.mjs`) on a connection whose user may
 * make streams, where it is not made already, and gives the `unread` bucket its sources.
 *
 * @param {object} nc a connection to the installation's account
 */
export async function provisionBoard(nc) {
  const jsm = await jetstreamManager(nc);
  for (const stream of streams()) await jsm.streams.add(stream);
  const kvm = new Kvm(nc);
  for (const [bucket, options] of Object.entries(bucketOptions())) await kvm.create(bucket, options);
  const unread = `KV_${BUCKETS.unread}`;
  const { config } = await jsm.streams.info(unread);
  await jsm.streams.update(unread, { ...config, sources: unreadSources() });
}
